const { PrismaClient } = require('@prisma/client');
const { Order } = require('./models');
const knex = require('knex')({ client: 'pg' });
const { Pool } = require('pg');

const prisma = new PrismaClient();
const pool = new Pool();

async function listUsers() {
  return prisma.user.findMany({ where: { active: true } });
}

async function createUser(data) {
  return prisma.user.create({ data });
}

async function archiveOrders(id) {
  await Order.updateMany({ user: id }, { archived: true });
  return Order.find({ user: id });
}

async function removeInvoice(id) {
  return knex('invoices').where({ id }).del();
}

async function report() {
  const { rows } = await pool.query('SELECT o.id, u.email FROM orders o JOIN users u ON u.id = o.user_id');
  return rows;
}

async function audit(entry) {
  await pool.query(`INSERT INTO audit_log (entry) VALUES ($1)`, [entry]);
}

async function dynamicTable(table) {
  return pool.query(`SELECT * FROM ${table}`);
}

function notSql() {
  return 'Select a colour from the list';
}

module.exports = { listUsers, createUser, archiveOrders, removeInvoice, report, audit, dynamicTable, notSql };
