const jwt = require('jsonwebtoken');

// Planted: the token is decoded, never verified, so anyone can write their own.
function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const claims = jwt.decode(header.replace('Bearer ', ''));
  if (!claims) return res.status(401).end();
  req.user = claims;
  next();
}

module.exports = { requireAuth };
