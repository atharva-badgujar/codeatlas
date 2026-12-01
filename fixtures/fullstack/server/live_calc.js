function computeLateFee(amount, daysLate, rate) {
  let fee = (amount * rate * daysLate) / 365;
  if (fee < 5) {
    fee = 5;
  }
  if (fee > amount) {
    fee = amount;
  }
  const rounded = Math.round(fee * 100) / 100;
  return { fee: rounded, total: amount + rounded, daysLate };
}

module.exports = { computeLateFee };
