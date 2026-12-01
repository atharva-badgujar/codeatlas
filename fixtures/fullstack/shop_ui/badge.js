function renderBadge(label, count, tone) {
  const classes = ['badge', `badge-${tone}`];
  if (count > 99) {
    classes.push('badge-wide');
  }
  const shown = count > 99 ? '99+' : String(count);
  return `<span class="${classes.join(' ')}">${label} ${shown}</span>`;
}
module.exports = { renderBadge };
