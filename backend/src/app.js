const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const config = require('./config');
const db = require('./db');
const { authenticate, requireRole } = require('./middleware/auth');
const { notFoundHandler, errorHandler } = require('./middleware/error');

const app = express();
app.set('trust proxy', 1);
app.use(helmet());
app.use(cors({
  origin: config.clientUrl,
  exposedHeaders: ['X-Refresh-Token']
}));
app.use(express.json({ limit: '100kb' }));

app.get('/api/health', (req, res) => res.json({ status: 'ok' }));

// Public read endpoints used by the guest-facing website.
app.get('/api/accommodations', async (req, res, next) => {
  try {
    const items = [];
    if (db && typeof db.query === 'function') {
      try {
        const roomsRes = await db.query('SELECT * FROM rooms WHERE active = true ORDER BY room_number');
        for (const r of roomsRes.rows || []) {
          items.push({
            ...r,
            id: `room-${r.id}`,
            type: 'room',
            name: r.name || r.room_name || r.room_number || r.title || 'Room',
            capacity: r.capacity ?? r.max_guests ?? r.guests ?? 2,
            rate: r.rate ?? r.rate_per_night ?? r.price ?? r.nightly_rate ?? 0,
            status: r.status || 'available'
          });
        }
      } catch (err) {
        if (err.code !== '42P01') throw err;
      }
      try {
        const cottagesRes = await db.query('SELECT * FROM cottages WHERE active = true ORDER BY name');
        for (const c of cottagesRes.rows || []) {
          items.push({
            ...c,
            id: `cottage-${c.id}`,
            type: 'cottage',
            name: c.name || c.cottage_name || c.title || 'Cottage',
            capacity: c.capacity ?? c.max_guests ?? c.guests ?? 4,
            rate: c.rate ?? c.price ?? c.hourly_rate ?? 0,
            status: c.status || 'available'
          });
        }
      } catch (err) {
        if (err.code !== '42P01') throw err;
      }
    }
    return res.json(items);
  } catch (err) {
    return next(err);
  }
});

app.get('/api/facilities', async (req, res, next) => {
  try {
    const result = await db.query('SELECT * FROM facilities ORDER BY id');
    return res.json(result.rows || []);
  } catch (err) {
    if (err.code === '42P01') return res.json([]);
    return next(err);
  }
});

app.get('/api/gallery', async (req, res, next) => {
  try {
    const result = await db.query('SELECT * FROM gallery ORDER BY id');
    return res.json(result.rows || []);
  } catch (err) {
    if (err.code === '42P01') return res.json([]);
    return next(err);
  }
});

app.get('/api/rentals', async (req, res, next) => {
  try {
    const result = await db.query('SELECT * FROM rentals ORDER BY id');
    return res.json(result.rows || []);
  } catch (err) {
    if (err.code === '42P01') return res.json([]);
    return next(err);
  }
});

app.use('/api/auth', require('./routes/auth'));

const staff = [authenticate];
const admin = [authenticate, requireRole('admin')];

app.use('/api/users', admin, require('./routes/users'));
app.use('/api/rates', admin, require('./routes/rates'));
// GET settings is public for guest-page initialization; PUT enforces admin auth in the router.
app.use('/api/settings', require('./routes/settings'));

app.use('/api/cottages', staff, require('./routes/cottages'));
app.use('/api/rooms', staff, require('./routes/rooms'));
app.use('/api/guest-counts', staff, require('./routes/guestCounts'));
app.use('/api/guests', staff, require('./routes/guests'));
app.use('/api/reservations', staff, require('./routes/reservations'));

app.use(notFoundHandler);
app.use(errorHandler);

module.exports = app;