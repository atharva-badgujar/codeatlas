// Retired copy of server/live_calc.js, kept for reference.
function computeLateFeeOld(principal, late, pct) {
  let charge = (principal * pct * late) / 365;
  if (charge < 5) {
    charge = 5;
  }
  if (charge > principal) {
    charge = principal;
  }
  const cents = Math.round(charge * 100) / 100;
  return { fee: cents, total: principal + cents, late };
}

function retiredFn() {
  return 'nothing calls this';
}

module.exports = { computeLateFeeOld };
