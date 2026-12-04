const express = require('express');
const db = require('./database');

const router = express.Router();
const { requireSuperAdmin } = require('./auth');

/**
 * PATIENTS ENDPOINTS
 */

// List all patients
router.get('/patients', async (req, res) => {
  try {
    const { rows } = await db.query('SELECT * FROM patients WHERE deleted_at IS NULL ORDER BY updated_at DESC NULLS LAST, created_at DESC');
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Create a new patient
router.post('/patients', async (req, res) => {
  const { first_name, last_name, age, height, goal, phone, tags } = req.body;
  if (!first_name || !last_name || !age || !height) {
    return res.status(400).json({ error: 'Missing required fields' });
  }

  try {
    // Chequear duplicidad
    const existing = await db.query(
      'SELECT id FROM patients WHERE first_name = $1 AND last_name = $2 AND age = $3 AND deleted_at IS NULL', 
      [first_name, last_name, parseInt(age)]
    );
    if (existing.rows.length > 0) {
      return res.status(400).json({ error: 'Ya existe un paciente registrado con ese mismo nombre, apellido y edad.' });
    }
    const result = await db.query(
      'INSERT INTO patients (first_name, last_name, age, height, goal, phone, tags) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id',
      [first_name, last_name, parseInt(age), parseFloat(height), goal || null, phone || null, JSON.stringify(tags || [])]
    );
    res.status(201).json({ id: result.rows[0].id });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// List deleted patients (papelera)
router.get('/patients/deleted', requireSuperAdmin, async (req, res) => {
  try {
    const { rows } = await db.query(
      'SELECT * FROM patients WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC'
    );
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get a single patient
router.get('/patients/:id', async (req, res) => {
  try {
    const { rows } = await db.query('SELECT * FROM patients WHERE id = $1', [req.params.id]);
    if (rows.length === 0) return res.status(404).json({ error: 'Patient not found' });
    res.json(rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Update full patient profile
router.put('/patients/:id', async (req, res) => {
  const { first_name, last_name, age, height, goal, phone, tags, next_appointment } = req.body;
  if (!first_name || !last_name || !age || !height) {
    return res.status(400).json({ error: 'Missing required fields' });
  }

  try {
    await db.query(
      `UPDATE patients 
       SET first_name = $1, last_name = $2, age = $3, height = $4, goal = $5, phone = $6, tags = $7, next_appointment = $8
       WHERE id = $9`,
      [first_name, last_name, parseInt(age), parseFloat(height), goal || null, phone || null, JSON.stringify(tags || []), next_appointment || null, req.params.id]
    );
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Update a patient's next appointment
router.put('/patients/:id/next_appointment', async (req, res) => {
  const { next_appointment } = req.body;
  try {
    // Si next_appointment es string vacio o null, pasamos null a la DB
    await db.query('UPDATE patients SET next_appointment = $1 WHERE id = $2', [next_appointment || null, req.params.id]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Update a patient's goal
router.put('/patients/:id/goal', async (req, res) => {
  const { goal } = req.body;
  try {
    await db.query('UPDATE patients SET goal = $1 WHERE id = $2', [goal, req.params.id]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Delete a patient (borrado lógico: queda en la papelera y se puede restaurar)
router.delete('/patients/:id', async (req, res) => {
  try {
    const result = await db.query(
      'UPDATE patients SET deleted_at = CURRENT_TIMESTAMP WHERE id = $1 AND deleted_at IS NULL RETURNING id',
      [req.params.id]
    );
    if (result.rowCount === 0) return res.status(404).json({ error: 'Paciente no encontrado.' });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Restore a deleted patient
router.post('/patients/:id/restore', requireSuperAdmin, async (req, res) => {
  try {
    const result = await db.query(
      'UPDATE patients SET deleted_at = NULL WHERE id = $1 AND deleted_at IS NOT NULL RETURNING id',
      [req.params.id]
    );
    if (result.rowCount === 0) return res.status(404).json({ error: 'El paciente no está en la papelera.' });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * CONSULTATIONS ENDPOINTS
 */

const calculateBmi = (weight, height) => {
  // Soporte para alturas en cm (ej. 175) o en metros (ej. 1.75)
  const heightInMeters = height > 3 ? height / 100 : height;
  return (parseFloat(weight) / (heightInMeters * heightInMeters)).toFixed(2);
};

// Update a consultation (fecha, peso, notas). El IMC se recalcula.
router.put('/consultations/:id', async (req, res) => {
  const { weight, notes, date } = req.body;
  if (!weight || isNaN(parseFloat(weight)) || parseFloat(weight) <= 0) {
    return res.status(400).json({ error: 'Ingresá un peso válido.' });
  }
  if (!date) {
    return res.status(400).json({ error: 'Ingresá la fecha de la consulta.' });
  }

  try {
    const { rows } = await db.query(
      `SELECT p.height FROM consultations c JOIN patients p ON p.id = c.patient_id
       WHERE c.id = $1 AND c.deleted_at IS NULL`,
      [req.params.id]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Consulta no encontrada.' });

    const bmi = calculateBmi(weight, rows[0].height);
    await db.query(
      'UPDATE consultations SET date = $1, weight = $2, bmi = $3, notes = $4 WHERE id = $5',
      [date, parseFloat(weight), bmi, notes || null, req.params.id]
    );
    res.json({ success: true, bmi });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Delete a consultation (borrado lógico)
router.delete('/consultations/:id', async (req, res) => {
  try {
    const result = await db.query(
      'UPDATE consultations SET deleted_at = CURRENT_TIMESTAMP WHERE id = $1 AND deleted_at IS NULL RETURNING id',
      [req.params.id]
    );
    if (result.rowCount === 0) return res.status(404).json({ error: 'Consulta no encontrada.' });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get history of consultations for a patient
router.get('/patients/:id/consultations', async (req, res) => {
  try {
    const { rows } = await db.query('SELECT * FROM consultations WHERE patient_id = $1 AND deleted_at IS NULL ORDER BY date DESC, id DESC', [req.params.id]);
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Add a new consultation
router.post('/patients/:id/consultations', async (req, res) => {
  const patient_id = req.params.id;
  const { weight, notes, date, next_appointment } = req.body;

  if (!weight) {
    return res.status(400).json({ error: 'Weight is required' });
  }

  try {
    const patientResult = await db.query('SELECT height FROM patients WHERE id = $1', [patient_id]);
    if (patientResult.rows.length === 0) {
      return res.status(404).json({ error: 'Patient not found' });
    }

    const bmi = parseFloat(calculateBmi(weight, patientResult.rows[0].height));

    let result;
    if (date) {
      result = await db.query(
        'INSERT INTO consultations (patient_id, date, weight, bmi, notes) VALUES ($1, $2, $3, $4, $5) RETURNING id',
        [patient_id, date, weight, bmi.toFixed(2), notes || null]
      );
    } else {
      // Forzar fecha de Buenos Aires (GMT-3) si no se provee desde Frontend
      result = await db.query(
        "INSERT INTO consultations (patient_id, date, weight, bmi, notes) VALUES ($1, CURRENT_TIMESTAMP AT TIME ZONE 'UTC' AT TIME ZONE 'America/Argentina/Buenos_Aires', $2, $3, $4) RETURNING id",
        [patient_id, weight, bmi.toFixed(2), notes || null]
      );
    }
    
    if (next_appointment) {
      await db.query('UPDATE patients SET next_appointment = $1 WHERE id = $2', [next_appointment, patient_id]);
    }
    
    res.status(201).json({ id: result.rows[0].id, bmi: bmi.toFixed(2) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});


module.exports = router;
