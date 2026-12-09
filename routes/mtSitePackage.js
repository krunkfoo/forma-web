const express=require('express');
const {requireAppKey}=require('./maketurn');
const {createService}=require('../lib/sitePackage');
function createRouter(service=createService()){
  const router=express.Router();
  function gate(req,res,next){if(process.env.PROPERTY_CONTEXT_ENABLED!=='1')return res.status(503).json({error:'property_context_off'});next();}
  const sitePackage=async(req,res)=>{
    const {lat,lon,apn,county}=req.method==='POST'?req.body||{}:req.query;
    const coordinates=['string','number'].includes(typeof lat)&&['string','number'].includes(typeof lon)&&/^-?\d+(?:\.\d+)?$/.test(String(lat))&&/^-?\d+(?:\.\d+)?$/.test(String(lon))&&Math.abs(Number(lat))<=90&&Math.abs(Number(lon))<=180;
    const parcelId=typeof apn==='string'&&/^[A-Za-z0-9-]{1,40}$/.test(apn)&&['sonoma','sanFrancisco'].includes(county);
    if(!coordinates&&!parcelId)return res.status(400).json({error:'invalid_location'});
    try{const data=await service.get(parcelId?{apn,county}:{lat:Number(lat),lon:Number(lon)});res.set('Cache-Control','no-store').json(data);}catch{res.status(502).json({error:'site_package_unavailable'});}
  };
  router.post('/site-package',requireAppKey,gate,sitePackage);
  // Deprecated: shipped app builds still send coordinates in the URL.
  router.get('/site-package',requireAppKey,gate,sitePackage);
  for(const [kind,mime,method] of [['terrain','application/octet-stream','getTerrain'],['texture','image/jpeg','getTexture']])router.get(`/site-package/${kind}/:id`,requireAppKey,gate,(req,res)=>{if(!/^[a-f0-9]{64}$/.test(req.params.id))return res.sendStatus(404);const bytes=service[method](req.params.id);if(!bytes)return res.sendStatus(404);res.set('Content-Type',mime).set('Cache-Control','private, max-age=86400').send(bytes);});
  return router;
}
module.exports={createRouter};
