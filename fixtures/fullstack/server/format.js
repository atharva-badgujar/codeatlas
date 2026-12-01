function formatTotal(invoice) {
  const items = invoice.items || [];
  let total = 0;
  for (const item of items) {
    total += item.price * item.qty;
  }
  const rounded = Math.round(total * 100) / 100;
  return `${invoice.currency} ${rounded.toFixed(2)}`;
}

// Planted: same logic as formatTotal with every identifier renamed.
function formatAmount(doc) {
  const rows = doc.items || [];
  let sum = 0;
  for (const row of rows) {
    sum += row.price * row.qty;
  }
  const fixed = Math.round(sum * 100) / 100;
  return `${doc.currency} ${fixed.toFixed(2)}`;
}

module.exports = { formatTotal, formatAmount };
