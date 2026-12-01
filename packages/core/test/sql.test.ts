import { describe, expect, it } from 'vitest';
import { sqlTables } from '../src/index';

const t = (s: string) => sqlTables(s).map((x) => `${x.op}:${x.table}${x.dynamic ? '*' : ''}`);

describe('sqlTables', () => {
  it('reads, writes and deletes', () => {
    expect(t('SELECT * FROM orders o JOIN users u ON u.id = o.user_id WHERE o.id = $1')).toEqual(['read:orders', 'read:users']);
    expect(t('insert into public.order_items (a, b) values ($1, $2)')).toEqual(['write:order_items']);
    expect(t('UPDATE "Users" SET name = ? WHERE id = ?')).toEqual(['write:users']);
    expect(t('DELETE FROM sessions WHERE expires < now()')).toEqual(['delete:sessions']);
    expect(t('INSERT INTO audit (x) SELECT x FROM orders')).toEqual(['write:audit', 'read:orders']);
  });
  it('handles FROM lists, CTEs, subqueries and comments', () => {
    expect(t('select * from a, b x, c where a.id = b.id')).toEqual(['read:a', 'read:b', 'read:c']);
    expect(t('WITH recent AS (SELECT * FROM orders) SELECT * FROM recent JOIN users ON true')).toEqual(['read:orders', 'read:users']);
    expect(t('SELECT * FROM (SELECT id FROM t1) sub -- FROM hidden\n /* JOIN nope */')).toEqual(['read:t1']);
    expect(t("SELECT 'from fake' FROM real_table")).toEqual(['read:real_table']);
  });
  it('marks table names built at run time', () => {
    expect(t('SELECT * FROM ${table} WHERE id = 1')).toEqual(['read:${table}*']);
  });
  it('leaves ordinary text alone', () => {
    expect(t('Select a plan from the list below')).toEqual(['read:the']); // starts like SQL: the honest worst case
    expect(t('Please update your profile')).toEqual([]);
    expect(t('hello from Paris')).toEqual([]);
  });
});
