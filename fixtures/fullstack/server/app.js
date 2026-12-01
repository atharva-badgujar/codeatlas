const express = require('express');
const { listInvoices, getInvoice, createInvoice, requireAuth } = require('./handlers');

const app = express();
app.use('/api/mailboxes', require('./routes/mail')({}));

app.get('/api/invoices', listInvoices);
app.get('/api/invoices/:id', (req, res) => {
  res.json(getInvoice(req.params.id));
});
app.post('/api/invoices', requireAuth, createInvoice);

// Handlers are often wrapped (error catchers, auth decorators); the inner function is still the handler.
const catchAsync = (fn) => (req, res, next) => fn(req, res, next).catch(next);
app.get('/api/health', catchAsync(async (req, res) => {
  res.json({ ok: true });
}));

module.exports = { app };
