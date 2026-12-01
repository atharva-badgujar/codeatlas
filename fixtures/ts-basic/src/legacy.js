// CommonJS file: the import is a require() call, not an import declaration.
const { fmt } = require('./util');

function legacyFormat(n) {
  return fmt(n);
}

module.exports = { legacyFormat };
