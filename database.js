const { Pool, types } = require('pg');

// Las columnas TIMESTAMP (sin zona horaria) guardan la hora "de reloj" tal como se cargó (ej. turno a las 10:00).
// Por defecto pg las interpreta en la zona horaria del servidor (Render usa UTC), lo que corría los turnos 3 horas.
// Se devuelven siempre como "AAAA-MM-DDTHH:MM:SSZ" con la hora original, y el frontend las muestra en UTC.
types.setTypeParser(1114, (value) => `${value.replace(' ', 'T')}Z`);
require('dotenv').config();

// We use the DATABASE_URL environment variable if provided
// Otherwise, fallback to a local postgres instance (default testing).
const connectionString = process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/nutritionist';

const pool = new Pool({
  connectionString,
  ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: false } : false
});

// Si la base corta una conexión inactiva (Supabase lo hace al reiniciar o pausar el proyecto),
// sin este manejador el proceso entero se cae. Así solo se registra y el pool abre otra conexión.
pool.on('error', (err) => {
  console.error('Se perdió una conexión con la base:', err.message);
});

// Create tables
const initDB = async () => {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS patients (
        id SERIAL PRIMARY KEY,
        first_name VARCHAR(255) NOT NULL,
        last_name VARCHAR(255) NOT NULL,
        age INTEGER NOT NULL,
        height REAL NOT NULL,
        goal TEXT,
        phone VARCHAR(50),
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
      
      CREATE TABLE IF NOT EXISTS consultations (
        id SERIAL PRIMARY KEY,
        patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
        date TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        weight REAL NOT NULL,
        bmi REAL NOT NULL,
        notes TEXT
      );
    `);

    // Add new columns safely for the new features (Tags & Next Appointment)
    try {
      await pool.query('ALTER TABLE patients ADD COLUMN tags JSONB DEFAULT \'[]\'::jsonb');
      console.log('Added tags column to patients table');
    } catch (err) {
      // 42701 is the Postgres error code for "duplicate_column"
      if (err.code !== '42701') console.error('Error adding tags column:', err);
    }

    try {
      await pool.query('ALTER TABLE patients ADD COLUMN next_appointment TIMESTAMP');
      console.log('Added next_appointment column to patients table');
    } catch (err) {
      if (err.code !== '42701') {
         console.error('Error adding next_appointment column:', err);
      } else {
         // Si ya existía (probablemente como DATE), lo convertimos a TIMESTAMP para soportar horas
         try {
           await pool.query('ALTER TABLE patients ALTER COLUMN next_appointment TYPE TIMESTAMP');
         } catch(e) {}
      }
    }

    // Borrado lógico: los registros eliminados se marcan con fecha y se pueden restaurar
    await pool.query('ALTER TABLE patients ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMP');
    await pool.query('ALTER TABLE consultations ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMP');

    // Última modificación del paciente: se actualiza sola ante cualquier cambio en el paciente
    // o en sus consultas, para poder listar primero los pacientes con actividad reciente.
    const { rows: cols } = await pool.query(
      "SELECT 1 FROM information_schema.columns WHERE table_name = 'patients' AND column_name = 'updated_at'"
    );
    if (cols.length === 0) {
      await pool.query('ALTER TABLE patients ADD COLUMN updated_at TIMESTAMP');
      await pool.query(`
        UPDATE patients p SET updated_at = GREATEST(
          p.created_at,
          COALESCE((SELECT MAX(c.date) FROM consultations c WHERE c.patient_id = p.id AND c.deleted_at IS NULL), p.created_at)
        )
      `);
    }
    await pool.query(`
      CREATE OR REPLACE FUNCTION nutrifes_touch_patient() RETURNS trigger AS $$
      BEGIN
        NEW.updated_at := CURRENT_TIMESTAMP;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `);
    await pool.query(`
      CREATE OR REPLACE FUNCTION nutrifes_touch_patient_from_consultation() RETURNS trigger AS $$
      BEGIN
        UPDATE patients SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.patient_id;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `);
    await pool.query('DROP TRIGGER IF EXISTS patients_touch ON patients');
    await pool.query(
      'CREATE TRIGGER patients_touch BEFORE INSERT OR UPDATE ON patients FOR EACH ROW EXECUTE FUNCTION nutrifes_touch_patient()'
    );
    await pool.query('DROP TRIGGER IF EXISTS consultations_touch_patient ON consultations');
    await pool.query(
      'CREATE TRIGGER consultations_touch_patient AFTER INSERT OR UPDATE ON consultations FOR EACH ROW EXECUTE FUNCTION nutrifes_touch_patient_from_consultation()'
    );

    console.log('PostgreSQL Database initialized successfully');
  } catch (err) {
    console.error('Error initializing PostgreSQL database:', err);
  }
};

initDB();

module.exports = pool;
