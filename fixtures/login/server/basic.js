// Planted: passwords are stored and compared as plain text.
function checkLogin(user, password) {
  return user.password === password;
}

module.exports = { checkLogin };
