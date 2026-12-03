// Gera o hash da senha de login para colocar no .env (LOGIN_SENHA_HASH).
// Uso: node senha.js "minha senha"
const crypto = require('node:crypto');
const senha = process.argv[2];
if (!senha) { console.error('Uso: node senha.js "minha senha"'); process.exit(1); }
const sal = crypto.randomBytes(16).toString('hex');
console.log(`LOGIN_SENHA_HASH=scrypt$${sal}$${crypto.scryptSync(senha, sal, 64).toString('hex')}`);
