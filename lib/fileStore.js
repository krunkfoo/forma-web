// Where uploaded file bytes live. Phase 1 keeps them in Postgres (mt_file_parts). Object storage can replace
// this file later without touching the routes. `client` is the transaction the caller is in.
const mt = require('../db/mt');

module.exports = {
  put: (companyId, id, offset, buf, client) => mt.putPart(client, companyId, id, offset, buf),
  read: async (companyId, id, client) => Buffer.concat(await mt.readParts(client, companyId, id)),
  drop: (companyId, id, client) => mt.dropParts(client, companyId, id),
};
