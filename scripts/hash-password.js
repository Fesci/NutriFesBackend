// Genera el hash bcrypt para la variable ADMIN_PASSWORD_HASH y un JWT_SECRET aleatorio.
// Uso: npm run hash-password
// La contraseña se escribe en la terminal y no queda guardada en ningún archivo.
const readline = require('readline');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

rl.question('Contraseña nueva para la licenciada: ', async (password) => {
  rl.close();
  if (!password || password.length < 8) {
    console.error('\nLa contraseña tiene que tener al menos 8 caracteres.');
    process.exit(1);
  }
  const hash = await bcrypt.hash(password, 12);
  console.log('\nCargá estas variables en Render (Environment):\n');
  console.log(`ADMIN_PASSWORD_HASH=${hash}`);
  console.log(`JWT_SECRET=${crypto.randomBytes(48).toString('hex')}`);
  console.log('\n(ADMIN_USERNAME lo elegís vos, por ejemplo el nombre de la licenciada.)');
});
