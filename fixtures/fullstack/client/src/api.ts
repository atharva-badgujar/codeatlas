export const loadInvoices = () => fetch('/api/invoices').then((r) => r.json());

export const loadInvoice = (id: string) => fetch(`/api/invoices/${id}`).then((r) => r.json());

export const createInvoiceCall = (body: unknown) =>
  fetch('/api/invoices', { method: 'POST', body: JSON.stringify(body) });

// Planted: no server route serves this URL.
export const loadGhost = () => fetch('/api/ghost');

export const pyHealth = () => fetch('/api/py/health');

// Mounted router: the route is `router.get('/')` in server/routes/mail.js, served under /api/mailboxes.
export const loadMailboxes = () => fetch('/api/mailboxes');
export const sendMail = (id: string) => fetch(`/api/mailboxes/${id}/send`, { method: 'POST' });

// Another company's API: no route of ours can answer these, so they must not be reported as broken links.
const ZOHO = `https://accounts.zoho.${'com'}`;
export const zohoToken = () => fetch(`${ZOHO}/oauth/v2/token`, { method: 'POST' });
export const driveUpload = () => fetch('https://www.googleapis.com/upload/drive/v3/files', { method: 'POST' });
