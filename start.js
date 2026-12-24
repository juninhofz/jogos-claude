// Liga os 5 jogos num processo so (economiza memoria no plano gratis).
// O RABISCO atende na porta publica e repassa /strike, /lobo, /monges e /corrida.
const path = require('path');
const PUBLIC_PORT = process.env.PORT || 3000;
const LIST = [
  ['strike-zone', 3002], ['lobisomem', 3003], ['duelo-monges', 3004], ['tombo-turbo', 3005],
  ['rabisco', PUBLIC_PORT]
];
process.on('uncaughtException', (e) => console.error('erro:', e));
process.on('unhandledRejection', (e) => console.error('erro:', e));
for (const [dir, port] of LIST) {
  process.env.PORT = String(port);
  require(path.join(__dirname, dir, 'server.js'));
}
