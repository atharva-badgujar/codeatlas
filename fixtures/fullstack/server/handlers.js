const invoices = [];

function listInvoices(req, res) {
  res.json(invoices);
}

function getInvoice(id) {
  return invoices.find((i) => i.id === id);
}

function createInvoice(req, res) {
  const inv = buildInvoice(req.body);
  invoices.push(inv);
  res.status(201).json(inv);
}

function buildInvoice(body) {
  return { id: String(invoices.length + 1), ...body };
}

function requireAuth(req, res, next) {
  if (!req.headers.authorization) return res.status(401).end();
  next();
}

// Planted: nothing calls or references this function.
function orphanHelper(x) {
  return x * 2;
}

module.exports = { listInvoices, getInvoice, createInvoice, requireAuth };
