const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const config = require('./config');
const db = require('./db');
const { authenticate, requireRole } = require('./middleware/auth');
const { notFoundHandler, errorHandler } = require('./middleware/error');
const uploadRoutes = require('./routes/uploadRoutes');

const app = express();
app.set('trust proxy', 1);
app.use(helmet());

const rentalsRouter = require('./routes/rentals');
app.use('/api/rentals', rentalsRouter);
app.use('/api/reservations/:id/rentals', rentalsRouter);

const allowedOrigins = String(config.clientUrl || '')
  .split(',')
  .map((s) => s.trim().replace(/\/$/, ''))
  .filter(Boolean);
const vercelPreview = /^https:\/\/rrg-management-system-[a-z0-9]+-yanaa1605\.vercel\.app$/;

app.use(
  cors({
    origin(origin, callback) {
      if (!origin) return callback(null, true);
      if (allowedOrigins.includes(origin) || vercelPreview.test(origin)) {
        return callback(null, true);
      }
      return callback(null, false);
    },
    exposedHeaders: ['X-Refresh-Token'],
  })
);
app.use(express.json({ limit: '100kb' }));

const staff = [authenticate];
const admin = [authenticate, requireRole('admin')];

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

function normalizeDayUseRates(raw) {
  const obj = raw && typeof raw === 'object' ? raw : {};
  return {
    Morning: Number(obj.Morning ?? obj.morning ?? 0) || 0,
    Afternoon: Number(obj.Afternoon ?? obj.afternoon ?? 0) || 0,
    Night: Number(obj.Night ?? obj.night ?? 0) || 0,
  };
}

function normalizeAmenities(raw) {
  if (Array.isArray(raw)) {
    return raw.map((x) => String(x || '').trim()).filter(Boolean);
  }
  if (typeof raw === 'string') {
    return raw.split(',').map((x) => x.trim()).filter(Boolean);
  }
  return [];
}

function pickUpdatedString(incoming, fallback) {
  if (incoming === undefined || incoming === null) return fallback ?? '';
  const trimmed = String(incoming).trim();
  return trimmed === '' ? (fallback ?? '') : trimmed;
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

async function getTableColumnTypes(tableName) {
  const res = await db.query(
    `SELECT column_name, data_type, udt_name
     FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = $1`,
    [tableName]
  );
  const map = new Map();
  for (const row of res.rows || []) {
    map.set(row.column_name, {
      dataType: String(row.data_type || '').toLowerCase(),
      udtName: String(row.udt_name || '').toLowerCase(),
    });
  }
  return map;
}

function formatColumnValue(value, colInfo) {
  if (!colInfo) return { cast: '', val: value };
  const isJson = colInfo.dataType === 'json' || colInfo.dataType === 'jsonb';
  const isArray = colInfo.dataType === 'array' || colInfo.udtName.startsWith('_');

  if (isJson) {
    return {
      cast: `::${colInfo.dataType}`,
      val: JSON.stringify(value ?? []),
    };
  }
  if (isArray) {
    return {
      cast: '',
      val: Array.isArray(value) ? value : [],
    };
  }
  if (Array.isArray(value)) {
    return {
      cast: '',
      val: value.join(', '),
    };
  }
  return { cast: '', val: value };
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
      const dayUseRates = normalizeDayUseRates(
        req.body?.dayUseRates ?? req.body?.day_use_rates
      );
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

      const cols = await getTableColumnTypes('cottages');
      const candidates = [
        ['name', cottageName],
        ['type', cottageType],
        ['rate', rate],
        ['weekend_rate', weekendRate],
        ['capacity', capacity],
        ['active', active],
        ['status', active ? 'available' : 'unavailable'],
        ['images', images],
        ['day_use_rates', dayUseRates],
      ];

      const insertCols = [];
      const placeholders = [];
      const values = [];

      for (const [col, rawVal] of candidates) {
        if (cols.size > 0 && !cols.has(col)) continue;
        const formatted = formatColumnValue(rawVal, cols.get(col));
        insertCols.push(col);
        values.push(formatted.val);
        placeholders.push(`$${values.length}${formatted.cast}`);
      }

      const result = await db.query(
        `INSERT INTO cottages (${insertCols.join(', ')})
         VALUES (${placeholders.join(', ')})
         RETURNING *`,
        values
      );
      const created = result.rows[0];
      return res.status(201).json({
        ...created,
        id: created?.id ? `cottage-${created.id}` : undefined,
        type: 'cottage',
        cottage_type: created?.type,
        category: displayCategory,
        images: normalizeImages(created?.images),
        dayUseRates: normalizeDayUseRates(created?.day_use_rates),
        status: created?.active ? 'available' : 'unavailable',
      });
    }

    const roomNumber = String(
      req.body?.room_number || req.body?.name || req.body?.room_name || req.body?.title || ''
    ).trim();
    const rawType = String(req.body?.type ?? '').trim();
    const roomType = !rawType || rawType.toLowerCase() === 'room' ? 'family' : rawType;
    const description = String(req.body?.description ?? '').trim();
    const beds = String(req.body?.beds ?? 'Standard bedding').trim() || 'Standard bedding';
    const amenities = normalizeAmenities(req.body?.amenities);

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

    const cols = await getTableColumnTypes('rooms');
    const candidates = [
      ['room_number', roomNumber],
      ['name', roomNumber],
      ['type', roomType],
      ['description', description],
      ['beds', beds],
      ['amenities', amenities],
      ['rate_per_night', ratePerNight],
      ['rate', ratePerNight],
      ['weekend_rate', weekendRate],
      ['capacity', capacity],
      ['active', active],
      ['status', active ? 'available' : 'unavailable'],
      ['images', images],
    ];

    const insertCols = [];
    const placeholders = [];
    const values = [];

    for (const [col, rawVal] of candidates) {
      if (cols.size > 0 && !cols.has(col)) continue;
      const formatted = formatColumnValue(rawVal, cols.get(col));
      insertCols.push(col);
      values.push(formatted.val);
      placeholders.push(`$${values.length}${formatted.cast}`);
    }

    const safeValues = values.map((val, idx) => {
      const col = insertCols[idx];
      if (typeof val === "string" && ["code", "status", "type", "category", "room_number"].includes(col)) {
        return val.trim().slice(0, 20);
      }
      return val;
    });

    const result = await db.query(
      `INSERT INTO rooms (${insertCols.join(", ")})
      VALUES (${placeholders.join(", ")})
      RETURNING *`,
      safeValues
    );

    const created = result.rows[0];
    return res.status(201).json({
      ...created,
      id: created?.id ? `room-${created.id}` : undefined,
      name: created?.room_number || created?.name || roomNumber,
      category: 'Room',
      description: created?.description ?? '',
      beds: created?.beds || 'Standard bedding',
      amenities: normalizeAmenities(created?.amenities),
      rate: created?.rate_per_night ?? created?.rate ?? ratePerNight,
      images: normalizeImages(created?.images),
      status: created?.active === false ? 'unavailable' : 'available',
    });
  } catch (err) {
    console.error('POST /api/accommodations failed:', err);
    if (err?.code === '23505') {
      return res.status(409).json({ error: 'A room with that room_number already exists' });
    }
    if (err?.code === '23502' || err?.code === '22P02' || err?.code === '42703') {
      return res.status(400).json({ error: err.message });
    }
    return next(err);
  }
});

app.get('/api/accommodations', async (req, res, next) => {
  try {
    const items = [];

    if (db && typeof db.query === 'function') {
      const roomsRes = await db.query('SELECT * FROM rooms ORDER BY id ASC');
      for (const r of roomsRes.rows || []) {
        const isActive = r.active !== undefined ? Boolean(r.active) : true;
        const status = r.status || (isActive ? 'available' : 'unavailable');
        const rate = Number(r.rate_per_night ?? r.rate ?? r.price ?? r.nightly_rate ?? 0);

        items.push({
          ...r,
          id: r.id ? `room-${r.id}` : undefined,
          rawId: r.id,
          type: 'room',
          category: r.category || 'Room',
          bookingMode: 'overnight',
          room_category: r.type,
          name: r.room_number || r.name || r.room_name || r.title || 'Room',
          description: r.description ?? '',
          beds: r.beds || 'Standard bedding',
          amenities: normalizeAmenities(r.amenities),
          capacity: r.capacity ?? r.max_guests ?? r.guests ?? 2,
          rate,
          ratePerNight: rate,
          dayUseRates: { Morning: 0, Afternoon: 0, Night: 0 },
          images: normalizeImages(r.images),
          status,
          available: isActive && String(status).toLowerCase() === 'available',
        });
      }

      const cottagesRes = await db.query('SELECT * FROM cottages ORDER BY id ASC');
      for (const c of cottagesRes.rows || []) {
        const isActive = c.active !== undefined ? Boolean(c.active) : true;
        const status = c.status || (isActive ? 'available' : 'unavailable');
        const rate = Number(c.rate ?? c.rate_per_night ?? c.price ?? c.hourly_rate ?? 0);
        const dayUseRates = normalizeDayUseRates(c.day_use_rates);

        items.push({
          ...c,
          id: c.id ? `cottage-${c.id}` : undefined,
          rawId: c.id,
          type: 'cottage',
          category: c.category || 'Cottage',
          bookingMode: 'day_use',
          cottage_type: c.type,
          name: c.name || c.cottage_name || c.title || 'Cottage',
          capacity: c.capacity ?? c.max_guests ?? c.guests ?? 4,
          rate,
          ratePerNight: rate,
          dayUseRates: {
            Morning: Number(dayUseRates?.Morning ?? dayUseRates?.morning ?? rate),
            Afternoon: Number(dayUseRates?.Afternoon ?? dayUseRates?.afternoon ?? rate),
            Night: Number(dayUseRates?.Night ?? dayUseRates?.night ?? rate),
          },
          images: normalizeImages(c.images),
          status,
          available: isActive && String(status).toLowerCase() === 'available',
        });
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

      const cottageName = pickUpdatedString(
        req.body?.name ??
          req.body?.cottage_name ??
          req.body?.cottage_number ??
          req.body?.unit_name,
        existing.name
      );
      const cottageType =
        pickUpdatedString(req.body?.type ?? req.body?.cottage_type, existing.type) ||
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
      const hasDayUseField =
        req.body?.dayUseRates !== undefined || req.body?.day_use_rates !== undefined;
      const dayUseRates = hasDayUseField
        ? normalizeDayUseRates(req.body?.dayUseRates ?? req.body?.day_use_rates)
        : normalizeDayUseRates(existing.day_use_rates);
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
         SET name = $1, type = $2, rate = $3, weekend_rate = $4, capacity = $5, active = $6, images = $7::jsonb, day_use_rates = $8::jsonb
         WHERE id = $9
         RETURNING *`,
        [
          cottageName,
          cottageType,
          rate,
          weekendRate,
          capacity,
          active,
          JSON.stringify(finalImages),
          JSON.stringify(dayUseRates),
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
        dayUseRates: normalizeDayUseRates(row.day_use_rates),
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

    const roomNumber = pickUpdatedString(
      req.body?.room_number ?? req.body?.name ?? req.body?.room_name,
      existing.room_number
    );
    const rawType = String(req.body?.type ?? '').trim();
    const roomType =
      !rawType || rawType.toLowerCase() === 'room'
        ? existing.type || 'family'
        : rawType;
    const description = pickUpdatedString(req.body?.description, existing.description ?? '');
    const beds =
      pickUpdatedString(req.body?.beds, existing.beds || 'Standard bedding') ||
      'Standard bedding';
    const amenities =
      req.body?.amenities !== undefined
        ? normalizeAmenities(req.body.amenities)
        : normalizeAmenities(existing.amenities);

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
       SET room_number = $1, type = $2, description = $3, beds = $4, amenities = $5::jsonb, rate_per_night = $6, weekend_rate = $7, capacity = $8, active = $9, images = $10::jsonb
       WHERE id = $11
       RETURNING *`,
      [
        roomNumber,
        roomType,
        description,
        beds,
        JSON.stringify(amenities),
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
      description: row.description ?? '',
      beds: row.beds || 'Standard bedding',
      amenities: normalizeAmenities(row.amenities),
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
    images: normalizeImages(row?.images),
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
    const rawCapacity = req.body?.capacity;
    const capacity =
      rawCapacity === undefined || rawCapacity === null || rawCapacity === ''
        ? null
        : Number(rawCapacity);
    const rate = parseOptionalNonNegativeNumber(
      req.body?.rate ?? req.body?.price ?? 0
    );
    const operatingHours = String(
      req.body?.operating_hours ?? req.body?.operatingHours ?? ''
    ).trim();
    const rateNote = String(
      req.body?.rate_note ?? req.body?.rateNote ?? req.body?.access_note ?? ''
    ).trim();
    const images = normalizeImages(req.body?.images);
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
      `INSERT INTO facilities (name, description, capacity, rate, operating_hours, rate_note, images, active)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)
       RETURNING *`,
      [
        name,
        description,
        capacity,
        rate,
        operatingHours,
        rateNote,
        JSON.stringify(images),
        active,
      ]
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

    const name = pickUpdatedString(
      req.body?.name ?? req.body?.facility_name ?? req.body?.title,
      existing.name
    );
    const description = pickUpdatedString(req.body?.description, existing.description);
    const capacity =
      req.body?.capacity !== undefined && req.body?.capacity !== ''
        ? Number(req.body.capacity)
        : existing.capacity ?? null;
    const rate = parseOptionalNonNegativeNumber(
      req.body?.rate ?? req.body?.price ?? existing.rate ?? 0
    );
    const operatingHours = pickUpdatedString(
      req.body?.operating_hours ?? req.body?.operatingHours,
      existing.operating_hours
    );
    const rateNote = pickUpdatedString(
      req.body?.rate_note ?? req.body?.rateNote ?? req.body?.access_note,
      existing.rate_note
    );
    const hasImagesField = Object.prototype.hasOwnProperty.call(req.body || {}, 'images');
    const finalImages = hasImagesField
      ? normalizeImages(req.body.images)
      : normalizeImages(existing.images);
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
       SET name = $1, description = $2, capacity = $3, rate = $4, operating_hours = $5, rate_note = $6, images = $7::jsonb, active = $8
       WHERE id = $9
       RETURNING *`,
      [
        name,
        description,
        capacity,
        rate,
        operatingHours,
        rateNote,
        JSON.stringify(finalImages),
        active,
        facilityId,
      ]
    );

    return res.json(formatFacilityRow(updated.rows[0]));
  } catch (err) {
    return next(err);
  }
}

app.put('/api/facilities/:id', admin, handleUpdateFacility);
app.patch('/api/facilities/:id', admin, handleUpdateFacility);

app.delete('/api/facilities/:id', admin, async (req, res, next) => {
  try {
    if (!db || typeof db.query !== 'function') {
      return res.status(500).json({ error: 'Database connection unavailable' });
    }

    const facilityId = Number(String(req.params.id || '').replace(/^facility-/, ''));
    if (!Number.isInteger(facilityId) || facilityId <= 0) {
      return res.status(400).json({ error: 'Invalid facility id' });
    }

    const deleted = await db.query(
      'DELETE FROM facilities WHERE id = $1 RETURNING *',
      [facilityId]
    );
    if (!deleted.rowCount) {
      return res.status(404).json({ error: 'Facility not found' });
    }

    return res.json({ deleted: true, id: req.params.id });
  } catch (err) {
    return next(err);
  }
});

function formatGalleryRow(row) {
  return {
    ...row,
    id: row?.id ? `gallery-${row.id}` : undefined,
  };
}

app.get('/api/gallery', async (req, res, next) => {
  try {
    if (db && typeof db.query === 'function') {
      try {
        const result = await db.query('SELECT * FROM gallery ORDER BY id ASC');
        return res.json((result.rows || []).map(formatGalleryRow));
      } catch (_) {
        // Fallback if there's no gallery table
      }
    }
    return res.json([]);
  } catch (err) {
    return next(err);
  }
});

app.post('/api/gallery', admin, async (req, res, next) => {
  try {
    if (!db || typeof db.query !== 'function') {
      return res.status(500).json({ error: 'Database connection unavailable' });
    }

    const imageUrl = String(
      req.body?.image_url ?? req.body?.imageUrl ?? req.body?.url ?? ''
    ).trim();
    const title = String(req.body?.title ?? req.body?.name ?? '').trim();
    const caption = String(req.body?.caption ?? req.body?.description ?? '').trim();
    const category = String(req.body?.category ?? '').trim();

    if (!imageUrl) {
      return res.status(400).json({ error: 'Image URL is required' });
    }

    const result = await db.query(
      `INSERT INTO gallery (title, caption, image_url, category)
       VALUES ($1, $2, $3, $4)
       RETURNING *`,
      [title, caption, imageUrl, category]
    );

    return res.status(201).json(formatGalleryRow(result.rows[0]));
  } catch (err) {
    return next(err);
  }
});

async function handleUpdateGallery(req, res, next) {
  try {
    if (!db || typeof db.query !== 'function') {
      return res.status(500).json({ error: 'Database connection unavailable' });
    }

    const id = Number(String(req.params.id || '').replace(/^gallery-/, ''));
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'Invalid gallery id' });
    }

    const existingRes = await db.query('SELECT * FROM gallery WHERE id = $1', [id]);
    if (!existingRes.rowCount) {
      return res.status(404).json({ error: 'Gallery item not found' });
    }
    const existing = existingRes.rows[0];

    const imageUrl = pickUpdatedString(
      req.body?.image_url ?? req.body?.imageUrl ?? req.body?.url,
      existing.image_url
    );
    const title = pickUpdatedString(req.body?.title ?? req.body?.name, existing.title);
    const caption = pickUpdatedString(
      req.body?.caption ?? req.body?.description,
      existing.caption
    );
    const category = pickUpdatedString(req.body?.category, existing.category);

    if (!imageUrl) {
      return res.status(400).json({ error: 'Image URL is required' });
    }

    const updated = await db.query(
      `UPDATE gallery
       SET title = $1, caption = $2, image_url = $3, category = $4
       WHERE id = $5
       RETURNING *`,
      [title, caption, imageUrl, category, id]
    );

    return res.json(formatGalleryRow(updated.rows[0]));
  } catch (err) {
    return next(err);
  }
}

app.put('/api/gallery/:id', admin, handleUpdateGallery);
app.patch('/api/gallery/:id', admin, handleUpdateGallery);

app.delete('/api/gallery/:id', admin, async (req, res, next) => {
  try {
    if (!db || typeof db.query !== 'function') {
      return res.status(500).json({ error: 'Database connection unavailable' });
    }

    const id = Number(String(req.params.id || '').replace(/^gallery-/, ''));
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'Invalid gallery id' });
    }

    const deleted = await db.query(
      'DELETE FROM gallery WHERE id = $1 RETURNING *',
      [id]
    );
    if (!deleted.rowCount) {
      return res.status(404).json({ error: 'Gallery item not found' });
    }

    return res.json({ deleted: true, id: req.params.id });
  } catch (err) {
    return next(err);
  }
});

function formatRentalRow(row) {
  const isActive = row?.active !== undefined ? Boolean(row.active) : true;
  return {
    ...row,
    id: row?.id ? `rental-${row.id}` : undefined,
    active: isActive,
    status: row?.status || (isActive ? 'Available' : 'Unavailable'),
  };
}

app.get('/api/rentals', async (req, res, next) => {
  try {
    if (db && typeof db.query === 'function') {
      try {
        const result = await db.query('SELECT * FROM rentals ORDER BY id ASC');
        return res.json((result.rows || []).map(formatRentalRow));
      } catch (_) {
        // Fallback if there's no rentals table
      }
    }
    return res.json([]);
  } catch (err) {
    return next(err);
  }
});

app.post('/api/rentals', admin, async (req, res, next) => {
  try {
    if (!db || typeof db.query !== 'function') {
      return res.status(500).json({ error: 'Database connection unavailable' });
    }

    const name = String(
      req.body?.name ?? req.body?.rental_name ?? req.body?.title ?? ''
    ).trim();
    const description = String(req.body?.description ?? '').trim();
    const rate = parseOptionalNonNegativeNumber(
      req.body?.rate ?? req.body?.price ?? 0
    );
    const rawQty = req.body?.quantity ?? req.body?.stock ?? 1;
    const quantity = Number(rawQty);
    const active =
      req.body?.active !== undefined
        ? Boolean(req.body.active)
        : req.body?.status !== 'inactive' && req.body?.status !== 'Unavailable';

    if (!name) {
      return res.status(400).json({ error: 'Rental name is required' });
    }
    if (rate === null || Number.isNaN(rate)) {
      return res.status(400).json({ error: 'Rate must be 0 or greater' });
    }
    if (!Number.isInteger(quantity) || quantity < 0) {
      return res.status(400).json({ error: 'Quantity must be a whole number 0 or greater' });
    }

    const result = await db.query(
      `INSERT INTO rentals (name, description, rate, quantity, active)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [name, description, rate, quantity, active]
    );

    return res.status(201).json(formatRentalRow(result.rows[0]));
  } catch (err) {
    return next(err);
  }
});

async function handleUpdateRental(req, res, next) {
  try {
    if (!db || typeof db.query !== 'function') {
      return res.status(500).json({ error: 'Database connection unavailable' });
    }

    const id = Number(String(req.params.id || '').replace(/^rental-/, ''));
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'Invalid rental id' });
    }

    const existingRes = await db.query('SELECT * FROM rentals WHERE id = $1', [id]);
    if (!existingRes.rowCount) {
      return res.status(404).json({ error: 'Rental not found' });
    }
    const existing = existingRes.rows[0];

    const name = pickUpdatedString(
      req.body?.name ?? req.body?.rental_name ?? req.body?.title,
      existing.name
    );
    const description = pickUpdatedString(req.body?.description, existing.description);
    const rate = parseOptionalNonNegativeNumber(
      req.body?.rate ?? req.body?.price ?? existing.rate ?? 0
    );
    const rawQty =
      req.body?.quantity !== undefined
        ? req.body.quantity
        : req.body?.stock !== undefined
          ? req.body.stock
          : existing.quantity ?? 1;
    const quantity = Number(rawQty);
    const active =
      req.body?.active !== undefined
        ? Boolean(req.body.active)
        : req.body?.status !== undefined
          ? req.body.status !== 'inactive' && req.body.status !== 'Unavailable'
          : Boolean(existing.active);

    if (!name) {
      return res.status(400).json({ error: 'Rental name is required' });
    }
    if (rate === null || Number.isNaN(rate)) {
      return res.status(400).json({ error: 'Rate must be 0 or greater' });
    }
    if (!Number.isInteger(quantity) || quantity < 0) {
      return res.status(400).json({ error: 'Quantity must be a whole number 0 or greater' });
    }

    const updated = await db.query(
      `UPDATE rentals
       SET name = $1, description = $2, rate = $3, quantity = $4, active = $5
       WHERE id = $6
       RETURNING *`,
      [name, description, rate, quantity, active, id]
    );

    return res.json(formatRentalRow(updated.rows[0]));
  } catch (err) {
    return next(err);
  }
}

app.put('/api/rentals/:id', admin, handleUpdateRental);
app.patch('/api/rentals/:id', admin, handleUpdateRental);

app.delete('/api/rentals/:id', admin, async (req, res, next) => {
  try {
    if (!db || typeof db.query !== 'function') {
      return res.status(500).json({ error: 'Database connection unavailable' });
    }

    const id = Number(String(req.params.id || '').replace(/^rental-/, ''));
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'Invalid rental id' });
    }

    const deleted = await db.query(
      'DELETE FROM rentals WHERE id = $1 RETURNING *',
      [id]
    );
    if (!deleted.rowCount) {
      return res.status(404).json({ error: 'Rental not found' });
    }

    return res.json({ deleted: true, id: req.params.id });
  } catch (err) {
    return next(err);
  }
});

async function handleAvailabilityCheck(req, res, next) {
  try {
    const input = req.method === 'GET' ? req.query : req.body || {};

    const rawAccId =
      input.accommodation_id ??
      input.accommodationId ??
      input.room_id ??
      input.roomId ??
      input.cottage_id ??
      input.cottageId ??
      input.id ??
      '';
    const rawType = String(
      input.type ?? input.stayType ?? input.stay_type ?? ''
    )
      .trim()
      .toLowerCase();

    let kind = null;
    let numericId = null;

    const strId = String(rawAccId).trim();
    if (/^room[-_]?(\d+)$/i.test(strId)) {
      kind = 'room';
      numericId = Number(strId.match(/^room[-_]?(\d+)$/i)[1]);
    } else if (/^cottage[-_]?(\d+)$/i.test(strId)) {
      kind = 'cottage';
      numericId = Number(strId.match(/^cottage[-_]?(\d+)$/i)[1]);
    } else if (/^\d+$/.test(strId)) {
      numericId = Number(strId);
      if (
        rawType.includes('cottage') ||
        input.cottage_id !== undefined ||
        input.cottageId !== undefined
      ) {
        kind = 'cottage';
      } else {
        kind = 'room';
      }
    }

    const checkIn = input.check_in ?? input.checkIn ?? input.date ?? null;
    const checkOut = input.check_out ?? input.checkOut ?? null;
    const session = input.session
      ? String(input.session).trim().toLowerCase()
      : null;

    if (!numericId || !checkIn) {
      return res.json({ available: true, isAvailable: true });
    }

    let conflictCount = 0;

    if (kind === 'room' && db && typeof db.query === 'function') {
      const endDate = checkOut || checkIn;
      const { rows } = await db.query(
        `SELECT COUNT(*)::int AS count
         FROM reservations
         WHERE room_id = $1
           AND COALESCE(LOWER(status), '') NOT IN ('cancelled', 'canceled', 'rejected')
           AND check_in < $3
           AND COALESCE(check_out, check_in) > $2`,
        [numericId, checkIn, endDate]
      );
      conflictCount = rows[0]?.count ?? 0;
    } else if (kind === 'cottage' && db && typeof db.query === 'function') {
      if (checkOut && checkOut > checkIn) {
        const { rows } = await db.query(
          `SELECT COUNT(*)::int AS count
           FROM reservations
           WHERE cottage_id = $1
             AND COALESCE(LOWER(status), '') NOT IN ('cancelled', 'canceled', 'rejected')
             AND check_in < $3
             AND COALESCE(check_out, check_in) > $2`,
          [numericId, checkIn, checkOut]
        );
        conflictCount = rows[0]?.count ?? 0;
      } else if (session) {
        const { rows } = await db.query(
          `SELECT COUNT(*)::int AS count
           FROM reservations
           WHERE cottage_id = $1
             AND COALESCE(LOWER(status), '') NOT IN ('cancelled', 'canceled', 'rejected')
             AND check_in::text = $2::text
             AND LOWER(COALESCE(session, '')) = $3`,
          [numericId, checkIn, session]
        );
        conflictCount = rows[0]?.count ?? 0;
      } else {
        const { rows } = await db.query(
          `SELECT COUNT(*)::int AS count
           FROM reservations
           WHERE cottage_id = $1
             AND COALESCE(LOWER(status), '') NOT IN ('cancelled', 'canceled', 'rejected')
             AND check_in::text = $2::text`,
          [numericId, checkIn]
        );
        conflictCount = rows[0]?.count ?? 0;
      }
    }

    const available = conflictCount === 0;
    return res.json({
      available,
      isAvailable: available,
      conflicts: conflictCount,
    });
  } catch (err) {
    if (err.code === '42703' || err.code === '42P01') {
      return res.json({ available: true, isAvailable: true });
    }
    return next(err);
  }
}

app.post('/api/availability/check', handleAvailabilityCheck);
app.get('/api/availability/check', handleAvailabilityCheck);
app.post('/api/reservations/check', handleAvailabilityCheck);

app.use('/api/auth', require('./routes/auth'));

app.use('/api/upload', authenticate, uploadRoutes);
app.use('/api/users', admin, require('./routes/users'));
app.use('/api/rates', admin, require('./routes/rates'));
app.use('/api/settings', authenticate, require('./routes/settings'));

app.use('/api/cottages', staff, require('./routes/cottages'));
app.use('/api/rooms', staff, require('./routes/rooms'));
app.use('/api/guest-counts', staff, require('./routes/guestCounts'));
app.use('/api/guests', staff, require('./routes/guests'));
app.use('/api/reservations', authenticate, require('./routes/reservations'));
app.use('/api/payments', staff, require('./routes/payments'));

app.use(notFoundHandler);
app.use(errorHandler);

module.exports = app;