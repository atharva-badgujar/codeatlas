// require() inside a function loads on demand, so it is a lazy import.
function load() {
  return require('./a');
}

module.exports = { load };
