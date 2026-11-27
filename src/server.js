'use strict';

require('dotenv').config();
const express = require('express');
const cors = require('cors');

const authRoutes = require('./routes/auth.routes');
const lookupRoutes = require('./routes/lookup.routes');
const surveyRoutes = require('./routes/survey.routes');
const dashboardRoutes = require('./routes/dashboard.routes');
const userRoutes = require('./routes/user.routes');
const cadreRoutes = require('./routes/cadre.routes');
const recordsRoutes = require('./routes/records.routes');
const misRoutes = require('./routes/mis.routes');
const validationRoutes = require('./routes/validation.routes');
const restorationRoutes = require('./routes/restoration.routes');
const restorationRecordsRoutes = require('./routes/restorationRecords.routes');
const moratoriumRoutes = require('./routes/moratorium.routes');

const app = express();
app.use(cors());
app.use(express.json());

app.get('/api/health', (req, res) => res.json({ ok: true }));
app.use('/api/auth', authRoutes);
app.use('/api/lookups', lookupRoutes);
app.use('/api/surveys', surveyRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/users', userRoutes);
app.use('/api/cadre', cadreRoutes);
app.use('/api/records', recordsRoutes);
app.use('/api/mis', misRoutes);
app.use('/api/validation', validationRoutes);
app.use('/api/restoration', restorationRoutes);
// Admin-facing read side of the same data — see restorationRecords.routes.js
// for why it is a separate router rather than more endpoints on the one above.
app.use('/api/restoration-records', restorationRecordsRoutes);
app.use('/api/moratorium', moratoriumRoutes);

// Mirrors the deployed errorHandler's contract: a route may throw an error
// carrying `status` and `expose = true` to return a deliberate 4xx with its own
// message. Without this, a validation failure that reads "Member code is
// required" in production came back here as a blank 500, so the same code
// behaved differently in the two environments. Anything without those fields is
// still an unexpected failure: logged in full, reported generically.
// eslint-disable-next-line no-unused-vars -- Express needs the 4-arg signature
app.use((err, req, res, next) => {
  const status = err.status || err.statusCode || 500;
  if (status >= 500) console.error(err);
  res.status(status).json({
    error: status < 500 && err.expose ? err.message : 'Internal server error',
  });
});

const PORT = process.env.PORT || 4000;
app.listen(PORT, () => console.log(`Flood survey API listening on :${PORT}`));
