require('dotenv').config();
const express = require('express');
const cors = require('cors');
const apiRoutes = require('./routes');
const db = require('./database');
const { authRouter, requireAuth, assertConfigured } = require('./auth');

const app = express();
const PORT = process.env.PORT || 3001;

// Render (y la mayoría de los hostings) ponen un proxy adelante: así req.ip es la IP real del cliente.
app.set('trust proxy', 1);

// CORS: solo se aceptan pedidos desde el frontend.
// CORS_ORIGINS acepta una lista separada por comas. Además se permiten los deploy previews de Netlify.
const allowedOrigins = (process.env.CORS_ORIGINS || 'https://nutrifes.netlify.app,http://localhost:5173')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);
const netlifyPreview = /^https:\/\/[a-z0-9-]+--nutrifes\.netlify\.app$/;

app.use(
  cors({
    origin(origin, callback) {
      // Sin origin = herramientas como curl o el health check de Render.
      if (!origin || allowedOrigins.includes(origin) || netlifyPreview.test(origin)) {
        return callback(null, true);
      }
      return callback(null, false);
    },
  })
);
app.use(express.json());

// Ping para mantenerlo despierto (ver .github/workflows/keep-alive.yml).
// Es público y no devuelve datos. Hace una consulta mínima a la base para que
// Render no apague el servicio y Supabase registre actividad y no pause el proyecto.
app.get('/api/health', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    await db.query('SELECT 1 FROM patients LIMIT 1');
    res.json({ ok: true });
  } catch (err) {
    console.error('Health check: la base no respondió', err.message);
    res.status(503).json({ ok: false });
  }
});

// Rutas públicas
app.use('/api', authRouter);

// Todo lo demás bajo /api requiere sesión iniciada
app.use('/api', requireAuth, apiRoutes);

// Basic health check
app.get('/', (req, res) => {
  res.send('Nutritionist API is running');
});

assertConfigured();

// Start Server
app.listen(PORT, () => {
  console.log(`Backend server running on http://localhost:${PORT}`);
});
