import { signToken } from '../server/src/auth.js';
console.log(signToken({ id: 1, username: 'admin', role: 'operator' }));
