function drawChip(text, total, kind) {
  const names = ['badge', `badge-${kind}`];
  if (total > 99) {
    names.push('badge-wide');
  }
  const out = total > 99 ? '99+' : String(total);
  return `<span class="${names.join(' ')}">${text} ${out}</span>`;
}
module.exports = { drawChip };
