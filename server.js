const express = require('express');
const cors = require('cors');
const Datastore = require('nedb-promises');
const { v4: uuidv4 } = require('uuid');
const path = require('path');
const dotenv = require('dotenv')

dotenv.config()
const app = express();
const PORT =process.env.PORT || 3001;

app.use(cors( {
  origin: "*"
}));
app.use(express.json());

// Databases
const membersDb = Datastore.create({ filename: path.join(__dirname, 'data/members.db'), autoload: true });
const paymentsDb = Datastore.create({ filename: path.join(__dirname, 'data/payments.db'), autoload: true });

// ─── HELPERS ────────────────────────────────────────────────────────────────

function getPaymentStatus(member) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const joiningDate = new Date(member.joiningDate);
  // Calculate this month's due date: same day-of-month as joining date
  const dueDateThisMonth = new Date(today.getFullYear(), today.getMonth(), joiningDate.getDate());

  // Find the latest payment
  return { dueDateThisMonth, joiningDate };
}

async function computeMemberStatus(member, payments) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  if (member.archived) return { paymentStatus: 'archived', nextDueDate: null, daysOverdue: 0 };

  const joiningDate = new Date(member.joiningDate);
  joiningDate.setHours(0, 0, 0, 0);

  if (today < joiningDate) return { paymentStatus: 'upcoming', nextDueDate: joiningDate, daysOverdue: 0 };

  // Sort payments descending
  const sorted = [...payments].sort((a, b) => new Date(b.paidDate) - new Date(a.paidDate));
  const lastPayment = sorted[0] || null;

  // Due date = same day of month as joining, for current month
  const dueDay = joiningDate.getDate();
  let dueDate = new Date(today.getFullYear(), today.getMonth(), dueDay);
  if (dueDate > today) {
    // Move to previous month if due date hasn't passed yet this month
    // Actually keep it: if today < dueDate, fee is not yet overdue
  }

  if (!lastPayment) {
    // Never paid — overdue from joining date
    const overdue = Math.floor((today - joiningDate) / (1000 * 60 * 60 * 24));
    return { paymentStatus: 'not_paid', nextDueDate: dueDate, daysOverdue: overdue };
  }

  const lastPaidDate = new Date(lastPayment.paidDate);
  lastPaidDate.setHours(0, 0, 0, 0);

  // Determine the period this payment covers
  // Payment covers one month from last payment's due cycle
  const lastDueDate = new Date(lastPayment.coveredMonth); // stored as ISO string
  const nextDue = new Date(lastDueDate.getFullYear(), lastDueDate.getMonth() + 1, dueDay);

  if (today <= nextDue) {
    // Check if last payment was on time
    if (lastPaidDate <= lastDueDate) {
      return { paymentStatus: 'paid', nextDueDate: nextDue, daysOverdue: 0 };
    } else {
      return { paymentStatus: 'paid_late', nextDueDate: nextDue, daysOverdue: 0 };
    }
  } else {
    // Next due has passed → overdue
    const overdue = Math.floor((today - nextDue) / (1000 * 60 * 60 * 24));
    return { paymentStatus: 'not_paid', nextDueDate: nextDue, daysOverdue: overdue };
  }
}

// ─── MEMBERS ────────────────────────────────────────────────────────────────

// GET all members
app.get('/api/members', async (req, res) => {
  try {
    const { archived } = req.query;
    const query = {};
    if (archived === 'true') query.archived = true;
    else if (archived === 'false') query.archived = { $ne: true };

    const members = await membersDb.find(query).sort({ name: 1 });

    const enriched = await Promise.all(members.map(async (m) => {
      const payments = await paymentsDb.find({ memberId: m._id }).sort({ paidDate: -1 });
      const status = await computeMemberStatus(m, payments);
      return { ...m, ...status, paymentCount: payments.length, lastPayment: payments[0] || null };
    }));

    res.json(enriched);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET single member
app.get('/api/members/:id', async (req, res) => {
  try {
    const member = await membersDb.findOne({ _id: req.params.id });
    if (!member) return res.status(404).json({ error: 'Member not found' });

    const payments = await paymentsDb.find({ memberId: member._id }).sort({ paidDate: -1 });
    const status = await computeMemberStatus(member, payments);
    res.json({ ...member, ...status, payments });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST create member
app.post('/api/members', async (req, res) => {
  try {
    const { name, phone, email, joiningDate, plan, monthlyFee, notes } = req.body;
    if (!name || !joiningDate) return res.status(400).json({ error: 'Name and joining date required' });

    const member = await membersDb.insert({
      _id: uuidv4(),
      name: name.trim(),
      phone: phone?.trim() || '',
      email: email?.trim() || '',
      joiningDate,
      plan: plan || 'Monthly',
      monthlyFee: parseFloat(monthlyFee) || 0,
      notes: notes?.trim() || '',
      archived: false,
      createdAt: new Date().toISOString(),
    });

    res.status(201).json(member);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PUT update member
app.put('/api/members/:id', async (req, res) => {
  try {
    const { name, phone, email, joiningDate, plan, monthlyFee, notes } = req.body;
    await membersDb.update(
      { _id: req.params.id },
      { $set: { name, phone, email, joiningDate, plan, monthlyFee: parseFloat(monthlyFee) || 0, notes, updatedAt: new Date().toISOString() } }
    );
    const updated = await membersDb.findOne({ _id: req.params.id });
    res.json(updated);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PATCH archive/unarchive member
app.patch('/api/members/:id/archive', async (req, res) => {
  try {
    const { archived } = req.body;
    await membersDb.update({ _id: req.params.id }, { $set: { archived: !!archived, updatedAt: new Date().toISOString() } });
    const updated = await membersDb.findOne({ _id: req.params.id });
    res.json(updated);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE member
app.delete('/api/members/:id', async (req, res) => {
  try {
    await membersDb.remove({ _id: req.params.id });
    await paymentsDb.remove({ memberId: req.params.id }, { multi: true });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── PAYMENTS ───────────────────────────────────────────────────────────────

// GET payments for member
app.get('/api/members/:id/payments', async (req, res) => {
  try {
    const payments = await paymentsDb.find({ memberId: req.params.id }).sort({ paidDate: -1 });
    res.json(payments);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST record payment
app.post('/api/members/:id/payments', async (req, res) => {
  try {
    const member = await membersDb.findOne({ _id: req.params.id });
    if (!member) return res.status(404).json({ error: 'Member not found' });

    const { paidDate, amount, coveredMonth, notes } = req.body;
    if (!paidDate || !coveredMonth) return res.status(400).json({ error: 'paidDate and coveredMonth required' });

    const payment = await paymentsDb.insert({
      _id: uuidv4(),
      memberId: req.params.id,
      paidDate,
      coveredMonth, // ISO date string of the month's due date this payment covers
      amount: parseFloat(amount) || member.monthlyFee,
      notes: notes?.trim() || '',
      createdAt: new Date().toISOString(),
    });

    res.status(201).json(payment);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// DELETE payment
app.delete('/api/payments/:id', async (req, res) => {
  try {
    await paymentsDb.remove({ _id: req.params.id });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── STATS ──────────────────────────────────────────────────────────────────

app.get('/api/stats', async (req, res) => {
  try {
    const allMembers = await membersDb.find({});
    const active = allMembers.filter(m => !m.archived);
    const archived = allMembers.filter(m => m.archived);

    const statuses = await Promise.all(active.map(async (m) => {
      const payments = await paymentsDb.find({ memberId: m._id });
      return computeMemberStatus(m, payments);
    }));

    const paid = statuses.filter(s => s.paymentStatus === 'paid').length;
    const paidLate = statuses.filter(s => s.paymentStatus === 'paid_late').length;
    const notPaid = statuses.filter(s => s.paymentStatus === 'not_paid').length;

    // Revenue this month
    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).toISOString();
    const allPayments = await paymentsDb.find({ paidDate: { $gte: monthStart.split('T')[0] } });
    const monthlyRevenue = allPayments.reduce((sum, p) => sum + (p.amount || 0), 0);

    res.json({ totalActive: active.length, archived: archived.length, paid, paidLate, notPaid, monthlyRevenue });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Create data dir and start
const fs = require('fs');
if (!fs.existsSync(path.join(__dirname, 'data'))) fs.mkdirSync(path.join(__dirname, 'data'));

app.listen(PORT, () => console.log(`✅ Gym API running on http://localhost:${PORT}`));
