const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');

// The correct version of everything app.js gets wrong: nothing here may be reported.
async function verifyLogin(user, password) {
  const ok = await bcrypt.compare(password, user.hash);
  if (!ok) throw new Error('Invalid email or password');
  return jwt.sign({ id: user.id }, process.env.JWT_SECRET, { expiresIn: '1h' });
}

module.exports = { verifyLogin };
