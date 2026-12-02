const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const config = require('./config');
const db = require('./db');
const { authenticate, requireRole } = require('./middleware/auth');
const { notFoundHandler, errorHandler } = require('./middleware/error');
const uploadRoutes = require('./routes/uploadRoutes');

const app = express();
app.set('trust proxy', 1); // Render sits behind a proxy
app.use(helmet());

// CORS allows only the real frontend address (CLIENT_URL), never "*"
// Allowed frontends: comma-separated list in config.clientUrl, plus this project's Vercel preview URLs
const allowedOrigins = String(config.clientUrl || '')
  .split(',')
  .map((s) => s.trim().replace(/\/$/, ''))
  .filter(Boolean);
const vercelPreview = /^https:\/\/rrg-management-system-[a-z0-9]+-yanaa1605\.vercel\.app$/;

app.use(
  cors({
    origin(origin, callback) {
      if (!origin) return callback(null, true); // curl, health checks
      if (allowedOrigins.includes(origin) || vercelPreview.test(origin)) {
        return callback(null, true);
      }
      return callback(null, false); // browser blocks it, server doesn't crash
    },
    exposedHeaders: ['X-Refresh-Token'],
  })
);
app.use(express.json({ limit: '100kb' }));

const staff = [authenticate]; // any logged-in cashier or admin
const admin = [authenticate, requireRole('admin')]; // FR-02: admin only

// Required by Activity 15: exactly {"status":"ok"}, no database
app.get('/api/health', (req, res) => res.json({ status: 'ok' }));

function parseOptionalNonNegativeNumber(value) {
  if (value === undefined || value === null || value === '') {
    return null;
  }
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? num : NaN;
}

function normalizeImages(rawImages) {
  if (!Array.isArray(rawImages)) return [];
  return rawImages
    .map((img) => {
      if (typeof img === 'string') return img.trim();
      if (img && typeof img === 'object') {
        return String(img.url || img.secure_url || img.src || '').trim();
      }
      return '';
    })
    .filter(Boolean);
}

function isCottageRequest(body) {
  const kind = String(
    body?.accommodationType || body?.category || body?.type || ''
  )
    .trim()
    .toLowerCase();

  return (
    kind === 'cottage' ||
    kind === 'cottages' ||
    kind === 'umbrella' ||
    kind === 'umbrellas' ||
    kind === 'unit' ||
    Boolean(body?.cottage_name || body?.cottage_number || body?.unit_name)
  );
}

app.post('/api/accommodations', admin, async (req, res, next) => {
  try {
    if (!db || typeof db.query !== 'function') {
      return res.status(500).json({ error: 'Database connection unavailable' });
    }

    const images = normalizeImages(req.body?.images);

    if (isCottageRequest(req.body)) {
      const cottageName = String(
        req.body?.name ||
          req.body?.cottage_name ||
          req.body?.cottage_number ||
          req.body?.unit_name ||
          req.body?.title ||
          ''
      ).trim();
      const cottageType =
        String(req.body?.type || req.body?.cottage_type || 'standard').trim() ||
        'standard';
      const capacity = Number(
        req.body?.capacity ?? req.body?.max_guests ?? req.body?.guests ?? 4
      );
      const rawRate =
        req.body?.rate ??
        req.body?.price ??
        req.body?.hourly_rate ??
        req.body?.day_rate ??
        req.body?.nightly_rate ??
        req.body?.nightlyRate ??
        req.body?.rate_per_night ??
        0;
      const rate = parseOptionalNonNegativeNumber(rawRate);
      const rawWeekendRate = req.body?.weekend_rate ?? req.body?.weekendRate;
      const weekendRate = parseOptionalNonNegativeNumber(rawWeekendRate);
      const active =
        req.body?.active !== undefined
          ? Boolean(req.body.active)
          : req.body?.isAvailable !== undefined
            ? Boolean(req.body.isAvailable) && req.body?.status !== 'Maintenance'
            : req.body?.status !== 'inactive' && req.body?.status !== 'Unavailable';
      const displayCategory =
        String(req.body?.category || '').trim() === 'Umbrella'
          ? 'Umbrella'
          : 'Cottage';

      if (!cottageName) {
        return res.status(400).json({ error: 'Cottage or unit name is required' });
      }
      if (!Number.isFinite(capacity) || capacity <= 0) {
        return res.status(400).json({ error: 'Capacity must be greater than 0' });
      }
      if (rate === null || Number.isNaN(rate)) {
        return res.status(400).json({ error: 'Rate must be 0 or greater' });
      }
      if (Number.isNaN(weekendRate)) {
        return res.status(400).json({ error: 'Weekend rate must be 0 or greater' });
      }

      const result = await db.query(
        `INSERT INTO cottages (name, type, rate, weekend_rate, capacity, active, images)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
         RETURNING *`,
        [
          cottageName,
          cottageType,
          rate,
          weekendRate,
          capacity,
          active,
          JSON.stringify(images),
        ]
      );
      const created = result.rows[0];
      return res.status(201).json({
        ...created,
        id: created?.id ? `cottage-${created.id}` : undefined,
        type: 'cottage',
        cottage_type: created?.type,
        category: displayCategory,
        images: normalizeImages(created?.images),
        status: created?.active ? 'available' : 'unavailable',
      });
    }

    // Matches CREATE TABLE rooms (room_number, type, rate_per_night, weekend_rate, capacity, active)
    const roomNumber = String(
      req.body?.room_number || req.body?.name || req.body?.room_name || req.body?.title || ''
    ).trim();
    const rawType = String(req.body?.type ?? '').trim();
    const roomType = !rawType || rawType.toLowerCase() === 'room' ? 'family' : rawType;

    const rawRatePerNight =
      req.body?.rate_per_night ??
      req.body?.nightly_rate ??
      req.body?.nightlyRate ??
      req.body?.ratePerNight ??
      req.body?.rate ??
      req.body?.price;
    const ratePerNight = parseOptionalNonNegativeNumber(rawRatePerNight);

    const rawWeekendRate = req.body?.weekend_rate ?? req.body?.weekendRate;
    const weekendRate = parseOptionalNonNegativeNumber(rawWeekendRate);

    const capacity = Number(req.body?.capacity ?? req.body?.max_guests);
    const active =
      req.body?.active !== undefined
        ? Boolean(req.body.active)
        : req.body?.status !== 'inactive' && req.body?.status !== 'Unavailable';

    if (!roomNumber) {
      return res.status(400).json({ error: 'Room number or name is required' });
    }
    if (!Number.isFinite(capacity) || capacity <= 0) {
      return res.status(400).json({ error: 'Capacity must be greater than 0' });
    }
    if (ratePerNight === null || Number.isNaN(ratePerNight)) {
      return res.status(400).json({ error: 'Rate per night must be 0 or greater' });
    }
    if (Number.isNaN(weekendRate)) {
      return res.status(400).json({ error: 'Weekend rate must be 0 or greater' });
    }

    const result = await db.query(
      `INSERT INTO rooms (room_number, type, rate_per_night, weekend_rate, capacity, active, images)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
       RETURNING *`,
      [
        roomNumber,
        roomType,
        ratePerNight,
        weekendRate,
        capacity,
        active,
        JSON.stringify(images),
      ]
    );

    const created = result.rows[0];
    return res.status(201).json({
      ...created,
      id: created?.id ? `room-${created.id}` : undefined,
      name: created?.room_number,
      category: 'Room',
      rate: created?.rate_per_night,
      images: normalizeImages(created?.images),
      status: created?.active ? 'available' : 'unavailable',
    });
  } catch (err) {
    if (err?.code === '23505') {
      return res.status(409).json({ error: 'A room with that room_number already exists' });
    }
    return next(err);
  }
});

// Public read endpoints for the frontend guest/browsing pages
app.get('/api/accommodations', async (req, res, next) => {
  try {
    const items = [];

    if (db && typeof db.query === 'function') {
      try {
        const roomsRes = await db.query('SELECT * FROM rooms ORDER BY id ASC');
        for (const r of roomsRes.rows || []) {
          const isActive = r.active !== undefined ? Boolean(r.active) : true;
          items.push({
            ...r,
            id: r.id ? `room-${r.id}` : undefined,
            type: 'room',
            category: r.category || 'Room',
            room_category: r.type,
            name: r.room_number || r.name || r.room_name || r.title || 'Room',
            capacity: r.capacity ?? r.max_guests ?? r.guests ?? 2,
            rate: r.rate_per_night ?? r.rate ?? r.price ?? r.nightly_rate ?? 0,
            images: normalizeImages(r.images),
            status: r.status || (isActive ? 'available' : 'unavailable'),
          });
        }
      } catch (_) {
        // Ignore if there's no rooms table or schema is different
      }

      try {
        const cottagesRes = await db.query('SELECT * FROM cottages ORDER BY id ASC');
        for (const c of cottagesRes.rows || []) {
          const isActive = c.active !== undefined ? Boolean(c.active) : true;
          items.push({
            ...c,
            id: c.id ? `cottage-${c.id}` : undefined,
            type: 'cottage',
            category: c.category || 'Cottage',
            cottage_type: c.type,
            name: c.name || c.cottage_name || c.title || 'Cottage',
            capacity: c.capacity ?? c.max_guests ?? c.guests ?? 4,
            rate: c.rate ?? c.price ?? c.hourly_rate ?? 0,
            images: normalizeImages(c.images),
            status: c.status || (isActive ? 'available' : 'unavailable'),
          });
        }
      } catch (_) {
        // Ignore if there's no cottages table or schema is different
      }
    }

    return res.json(items);
  } catch (err) {
    return next(err);
  }
});

async function handleUpdateAccommodation(req, res, next) {
  try {
    if (!db || typeof db.query !== 'function') {
      return res.status(500).json({ error: 'Database connection unavailable' });
    }

    const rawId = String(req.params.id || '').trim();
    const hasImagesField = Object.prototype.hasOwnProperty.call(req.body || {}, 'images');
    const parsedImages = hasImagesField ? normalizeImages(req.body.images) : null;

    if (rawId.startsWith('cottage-')) {
      const cottageId = Number(rawId.replace(/^cottage-/, ''));
      if (!Number.isInteger(cottageId) || cottageId <= 0) {
        return res.status(400).json({ error: 'Invalid cottage id' });
      }

      const existingRes = await db.query('SELECT * FROM cottages WHERE id = $1', [cottageId]);
      if (!existingRes.rowCount) {
        return res.status(404).json({ error: 'Cottage not found' });
      }
      const existing = existingRes.rows[0];

      const cottageName = String(
        req.body?.name ??
          req.body?.cottage_name ??
          req.body?.cottage_number ??
          req.body?.unit_name ??
          existing.name ??
          ''
      ).trim();
      const cottageType =
        String(req.body?.type ?? req.body?.cottage_type ?? existing.type ?? 'standard').trim() ||
        'standard';
      const capacity = Number(
        req.body?.capacity ?? req.body?.max_guests ?? existing.capacity ?? 4
      );
      const rawRate =
        req.body?.rate ??
        req.body?.price ??
        req.body?.hourly_rate ??
        req.body?.nightly_rate ??
        req.body?.rate_per_night ??
        existing.rate ??
        0;
      const rate = parseOptionalNonNegativeNumber(rawRate);
      const rawWeekendRate =
        req.body?.weekend_rate !== undefined
          ? req.body.weekend_rate
          : req.body?.weekendRate !== undefined
            ? req.body.weekendRate
            : existing.weekend_rate;
      const weekendRate = parseOptionalNonNegativeNumber(rawWeekendRate);
      const active =
        req.body?.isAvailable !== undefined
          ? Boolean(req.body.isAvailable) && req.body?.status !== 'Maintenance'
          : req.body?.active !== undefined
            ? Boolean(req.body.active)
            : req.body?.status !== undefined
              ? req.body.status !== 'inactive' && req.body.status !== 'Unavailable'
              : Boolean(existing.active);
      const finalImages = parsedImages !== null ? parsedImages : normalizeImages(existing.images);

      if (!cottageName) {
        return res.status(400).json({ error: 'Cottage name is required' });
      }
      if (!Number.isFinite(capacity) || capacity <= 0) {
        return res.status(400).json({ error: 'Capacity must be greater than 0' });
      }
      if (rate === null || Number.isNaN(rate)) {
        return res.status(400).json({ error: 'Rate must be 0 or greater' });
      }
      if (Number.isNaN(weekendRate)) {
        return res.status(400).json({ error: 'Weekend rate must be 0 or greater' });
      }

      const updated = await db.query(
        `UPDATE cottages
         SET name = $1, type = $2, rate = $3, weekend_rate = $4, capacity = $5, active = $6, images = $7::jsonb
         WHERE id = $8
         RETURNING *`,
        [
          cottageName,
          cottageType,
          rate,
          weekendRate,
          capacity,
          active,
          JSON.stringify(finalImages),
          cottageId,
        ]
      );

      const row = updated.rows[0];
      return res.json({
        ...row,
        id: `cottage-${row.id}`,
        type: 'cottage',
        cottage_type: row.type,
        category: String(req.body?.category || '').trim() === 'Umbrella' ? 'Umbrella' : 'Cottage',
        images: normalizeImages(row.images),
        status: row.active ? 'available' : 'unavailable',
      });
    }

    const roomId = Number(rawId.replace(/^room-/, ''));
    if (!Number.isInteger(roomId) || roomId <= 0) {
      return res.status(400).json({ error: 'Invalid room id' });
    }

    const existingRes = await db.query('SELECT * FROM rooms WHERE id = $1', [roomId]);
    if (!existingRes.rowCount) {
      return res.status(404).json({ error: 'Room not found' });
    }
    const existing = existingRes.rows[0];

    const roomNumber = String(
      req.body?.room_number ?? req.body?.name ?? req.body?.room_name ?? existing.room_number ?? ''
    ).trim();
    const rawType = String(req.body?.type ?? '').trim();
    const roomType =
      !rawType || rawType.toLowerCase() === 'room'
        ? existing.type || 'family'
        : rawType;

    const rawRatePerNight =
      req.body?.rate_per_night ??
      req.body?.nightly_rate ??
      req.body?.nightlyRate ??
      req.body?.ratePerNight ??
      req.body?.rate ??
      req.body?.price ??
      existing.rate_per_night;
    const ratePerNight = parseOptionalNonNegativeNumber(rawRatePerNight);

    const rawWeekendRate =
      req.body?.weekend_rate !== undefined
        ? req.body.weekend_rate
        : req.body?.weekendRate !== undefined
          ? req.body.weekendRate
          : existing.weekend_rate;
    const weekendRate = parseOptionalNonNegativeNumber(rawWeekendRate);

    const capacity = Number(
      req.body?.capacity ?? req.body?.max_guests ?? existing.capacity
    );
    const active =
      req.body?.isAvailable !== undefined
        ? Boolean(req.body.isAvailable) && req.body?.status !== 'Maintenance'
        : req.body?.active !== undefined
          ? Boolean(req.body.active)
          : Boolean(existing.active);
    const finalImages = parsedImages !== null ? parsedImages : normalizeImages(existing.images);

    if (!roomNumber) {
      return res.status(400).json({ error: 'Room number or name is required' });
    }
    if (!Number.isFinite(capacity) || capacity <= 0) {
      return res.status(400).json({ error: 'Capacity must be greater than 0' });
    }
    if (ratePerNight === null || Number.isNaN(ratePerNight)) {
      return res.status(400).json({ error: 'Rate per night must be 0 or greater' });
    }
    if (Number.isNaN(weekendRate)) {
      return res.status(400).json({ error: 'Weekend rate must be 0 or greater' });
    }

    const updated = await db.query(
      `UPDATE rooms
       SET room_number = $1, type = $2, rate_per_night = $3, weekend_rate = $4, capacity = $5, active = $6, images = $7::jsonb
       WHERE id = $8
       RETURNING *`,
      [
        roomNumber,
        roomType,
        ratePerNight,
        weekendRate,
        capacity,
        active,
        JSON.stringify(finalImages),
        roomId,
      ]
    );

    const row = updated.rows[0];
    return res.json({
      ...row,
      id: `room-${row.id}`,
      name: row.room_number,
      category: 'Room',
      rate: row.rate_per_night,
      images: normalizeImages(row.images),
      status: row.active ? 'available' : 'unavailable',
    });
  } catch (err) {
    if (err?.code === '23505') {
      return res.status(409).json({ error: 'A room with that room_number already exists' });
    }
    return next(err);
  }
}

app.put('/api/accommodations/:id', admin, handleUpdateAccommodation);
app.patch('/api/accommodations/:id', admin, handleUpdateAccommodation);

app.delete('/api/accommodations/:id', admin, async (req, res, next) => {
  try {
    if (!db || typeof db.query !== 'function') {
      return res.status(500).json({ error: 'Database connection unavailable' });
    }

    const rawId = String(req.params.id || '').trim();

    if (rawId.startsWith('cottage-')) {
      const cottageId = Number(rawId.replace(/^cottage-/, ''));
      if (!Number.isInteger(cottageId) || cottageId <= 0) {
        return res.status(400).json({ error: 'Invalid cottage id' });
      }
      const deleted = await db.query(
        'DELETE FROM cottages WHERE id = $1 RETURNING *',
        [cottageId]
      );
      if (!deleted.rowCount) {
        return res.status(404).json({ error: 'Cottage not found' });
      }
      return res.json({ deleted: true, id: rawId });
    }

    const roomId = Number(rawId.replace(/^room-/, ''));
    if (!Number.isInteger(roomId) || roomId <= 0) {
      return res.status(400).json({ error: 'Invalid room id' });
    }

    const deleted = await db.query(
      'DELETE FROM rooms WHERE id = $1 RETURNING *',
      [roomId]
    );
    if (!deleted.rowCount) {
      return res.status(404).json({ error: 'Room not found' });
    }

    return res.json({ deleted: true, id: rawId });
  } catch (err) {
    if (err?.code === '23503') {
      return res.status(409).json({
        error: 'Cannot delete room because existing reservations reference it',
      });
    }
    return next(err);
  }
});

function formatFacilityRow(row) {
  const isActive = row?.active !== undefined ? Boolean(row.active) : true;
  return {
    ...row,
    id: row?.id ? `facility-${row.id}` : undefined,
    active: isActive,
    status: row?.status || (isActive ? 'Available' : 'Unavailable'),
  };
}

app.get('/api/facilities', async (req, res, next) => {
  try {
    if (db && typeof db.query === 'function') {
      try {
        const result = await db.query('SELECT * FROM facilities ORDER BY id ASC');
        return res.json((result.rows || []).map(formatFacilityRow));
      } catch (_) {
        // Fallback if there's no facilities table
      }
    }
    return res.json([]);
  } catch (err) {
    return next(err);
  }
});

app.post('/api/facilities', admin, async (req, res, next) => {
  try {
    if (!db || typeof db.query !== 'function') {
      return res.status(500).json({ error: 'Database connection unavailable' });
    }

    const name = String(
      req.body?.name || req.body?.facility_name || req.body?.title || ''
    ).trim();
    const description = String(req.body?.description ?? '').trim();
    const capacity =
      req.body?.capacity !== undefined && req.body?.capacity !== ''
        ? Number(req.body.capacity)
        : null;
    const rate = parseOptionalNonNegativeNumber(
      req.body?.rate ?? req.body?.price ?? 0
    );
    const active =
      req.body?.active !== undefined
        ? Boolean(req.body.active)
        : req.body?.status !== 'inactive' && req.body?.status !== 'Unavailable';

    if (!name) {
      return res.status(400).json({ error: 'Facility name is required' });
    }
    if (capacity !== null && (!Number.isFinite(capacity) || capacity < 0)) {
      return res.status(400).json({ error: 'Capacity must be 0 or greater' });
    }
    if (rate === null || Number.isNaN(rate)) {
      return res.status(400).json({ error: 'Rate must be 0 or greater' });
    }

    const result = await db.query(
      `INSERT INTO facilities (name, description, capacity, rate, active)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [name, description, capacity, rate, active]
    );

    return res.status(201).json(formatFacilityRow(result.rows[0]));
  } catch (err) {
    return next(err);
  }
});

async function handleUpdateFacility(req, res, next) {
  try {
    if (!db || typeof db.query !== 'function') {
      return res.status(500).json({ error: 'Database connection unavailable' });
    }

    const facilityId = Number(String(req.params.id || '').replace(/^facility-/, ''));
    if (!Number.isInteger(facilityId) || facilityId <= 0) {
      return res.status(400).json({ error: 'Invalid facility id' });
    }

    const existingRes = await db.query('SELECT * FROM facilities WHERE id = $1', [facilityId]);
    if (!existingRes.rowCount) {
      return res.status(404).json({ error: 'Facility not found' });
    }
    const existing = existingRes.rows[0];

    const name = String(
      req.body?.name ?? req.body?.facility_name ?? req.body?.title ?? existing.name ?? ''
    ).trim();
    const description = String(req.body?.description ?? existing.description ?? '').trim();
    const capacity =
      req.body?.capacity !== undefined && req.body?.capacity !== ''
        ? Number(req.body.capacity)
        : existing.capacity ?? null;
    const rate = parseOptionalNonNegativeNumber(
      req.body?.rate ?? req.body?.price ?? existing.rate ?? 0
    );
    const active =
      req.body?.active !== undefined
        ? Boolean(req.body.active)
        : req.body?.status !== undefined
          ? req.body.status !== 'inactive' && req.body.status !== 'Unavailable'
          : Boolean(existing.active);

    if (!name) {
      return res.status(400).json({ error: 'Facility name is required' });
    }
    if (capacity !== null && (!Number.isFinite(capacity) || capacity < 0)) {
      return res.status(400).json({ error: 'Capacity must be 0 or greater' });
    }
    if (rate === null || Number.isNaN(rate)) {
      return res.status(400).json({ error: 'Rate must be 0 or greater' });
    }

    const updated = await db.query(
      `UPDATE facilities
       SET name = $1, description = $2, capacity = $3, rate = $4, active = $5
       WHERE id = $6
       RETURNING *`,
      [name, description, capacity, rate, active, facilityId]
    );

    return res.json(formatFacilityRow(updated.rows[0]));
  } catch (err) {
    return next(err);
  }
}

app.put('/api/facilities/:id', admin, handleUpdateFacility);
app.patch('/api/facilities/:id', admin, handleUpdateFacility);

app.get('/api/gallery', async (req, res, next) => {
  try {
    if (db && typeof db.query === 'function') {
      try {
        const result = await db.query('SELECT * FROM gallery');
        return res.json(result.rows || []);
      } catch (_) {
        // Fallback if there's no gallery table
      }
    }
    return res.json([]);
  } catch (err) {
    return next(err);
  }
});

app.get('/api/rentals', async (req, res, next) => {
  try {
    if (db && typeof db.query === 'function') {
      try {
        const result = await db.query('SELECT * FROM rentals');
        return res.json(result.rows || []);
      } catch (_) {
        // Fallback if there's no rentals table
      }
    }
    return res.json([]);
  } catch (err) {
    return next(err);
  }
});

app.use('/api/auth', require('./routes/auth'));

app.use('/api/upload', admin, uploadRoutes);
app.use('/api/users', admin, require('./routes/users'));
app.use('/api/rates', admin, require('./routes/rates'));
app.use('/api/settings', admin, require('./routes/settings'));

app.use('/api/cottages', staff, require('./routes/cottages'));
app.use('/api/rooms', staff, require('./routes/rooms'));
app.use('/api/guest-counts', staff, require('./routes/guestCounts'));
app.use('/api/guests', staff, require('./routes/guests'));
app.use('/api/reservations', staff, require('./routes/reservations'));

// Payments, rentals, dashboard and reports are added in Part 3

app.use(notFoundHandler);
app.use(errorHandler);

module.exports = app;