/* Sample data for the homepage, /sample.html and the tests. Not real: unit, rooms, sizes and bid prices are made up. */
window.SAMPLE = {
  unit: 'Unit 04',
  pins: [
    {
      id: 'P1', room: 'Living room', surface: 'walls', img: 'living', pin: [56, 36],
      note: 'Scuffs and nail holes beside the sofa.',
      alt: 'Sample photo of a living room wall with scuff marks and nail holes beside a sofa.',
      touchup: {
        action: 'Touch up walls', qty: 'about 60 sq ft', prep: 'light', coats: 1, finish: 'Match existing colour', price: 350,
        included: ['Patch nail holes', 'Spot prime patches', 'One coat on touched areas'],
        excluded: ['Repainting full walls', 'Ceiling repairs']
      },
      repaint: {
        action: 'Repaint walls', qty: 'about 320 sq ft', prep: 'light', coats: 2, finish: 'Eggshell, colour approximate', price: 1150,
        included: ['Patch nail holes', 'Cover floors', 'Two coats on walls'],
        excluded: ['Ceiling repairs', 'Trim replacement']
      }
    },
    {
      id: 'P2', room: 'Bedroom', surface: 'walls', img: 'bedroom', pin: [32, 52],
      note: 'Scuffs behind the door.',
      alt: 'Sample photo of a bedroom wall with scuff marks beside a door.',
      touchup: {
        action: 'Touch up walls', qty: 'about 40 sq ft', prep: 'light', coats: 1, finish: 'Match existing colour', price: 250,
        included: ['Spot prime scuffs', 'One coat on touched areas', 'Cover floors'],
        excluded: ['Repainting full walls']
      },
      repaint: {
        action: 'Repaint walls', qty: 'about 360 sq ft', prep: 'light', coats: 2, finish: 'Eggshell, colour approximate', price: 620,
        included: ['Spot prime scuffs', 'Two coats on walls', 'Cover floors'],
        excluded: ['Ceiling repairs', 'Trim replacement']
      }
    },
    {
      id: 'P3', room: 'Hallway', surface: 'ceiling', img: 'hall', pin: [50, 16],
      note: 'Yellowed marks on the ceiling around the light.',
      alt: 'Sample photo of a hallway ceiling with yellowed marks around the light.',
      touchup: {
        action: 'Touch up ceiling', qty: 'Measure on site', prep: 'light', coats: 1, finish: 'Match existing colour', price: 180,
        included: ['One coat on marked areas', 'Cover floors'],
        excluded: ['Repainting the full ceiling', 'Ceiling repairs']
      },
      repaint: {
        action: 'Repaint ceiling', qty: 'Measure on site', prep: 'none', coats: 2, finish: 'Flat white, colour approximate', price: 700,
        included: ['Two coats on ceiling', 'Cover floors'],
        excluded: ['Ceiling repairs']
      }
    }
  ]
};
