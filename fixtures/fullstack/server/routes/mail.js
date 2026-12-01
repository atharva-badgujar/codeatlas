// A router factory mounted in app.js under /api/mailboxes (the paths below are relative to that mount).
const express = require('express');

const listMail = (req, res) => res.json([]);
const sendMail = (req, res) => res.json({ sent: req.params.id });

module.exports = (ctx) => {
  const router = express.Router();
  router.get('/', listMail);
  router.post('/:id/send', sendMail);
  return router;
};
