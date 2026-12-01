import { loadInvoices, loadInvoice, pyHealth } from './api';

export function App() {
  loadInvoices();
  loadInvoice('1');
  pyHealth();
  return null;
}
