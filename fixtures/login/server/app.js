const express = require('express');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const { requireAuth } = require('./middleware');

const app = express();
const users = [];

const findUser = (email) => users.find((u) => u.email === email);

// Planted: the password check is never awaited, the two failures answer differently,
// the password is logged, and the signing secret is written into the code.
app.post('/api/login', async (req, res) => {
  const { email, password } = req.body;
  console.log('login attempt', email, password);
  const user = findUser(email);
  if (!user) return res.status(404).json({ error: 'User not found' });
  if (!bcrypt.compare(password, user.hash)) return res.status(401).json({ error: 'Wrong password' });
  const token = jwt.sign({ id: user.id }, 'keyboard-cat');
  res.json({ token });
});

// Planted: the password travels in the URL.
app.get('/api/signin', (req, res) => {
  const { email, password } = req.query;
  res.json({ ok: Boolean(findUser(email) && password) });
});

// Public on purpose.
app.post('/api/register', (req, res) => {
  users.push({ id: String(users.length + 1), ...req.body });
  res.status(201).end();
});

app.post('/api/orders', requireAuth, (req, res) => {
  res.status(201).json({ owner: req.user.id });
});
app.put('/api/orders/:id', requireAuth, (req, res) => {
  res.json({ id: req.params.id });
});
// Planted: every other route that changes orders checks who is calling; this one does not.
app.delete('/api/orders/:id', (req, res) => {
  res.status(204).end();
});

module.exports = { app };
