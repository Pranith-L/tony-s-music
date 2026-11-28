const path = require('node:path');
require('../backend/node_modules/dotenv').config({ path: path.join(__dirname, '../backend/.env'), quiet: true });
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required.');
const { PrismaClient } = require('../backend/node_modules/@prisma/client');
const prisma = new PrismaClient({
  datasources: {
    db: {
      url: process.env.DATABASE_URL
    }
  }
});

async function main() {
  try {
    const users = await prisma.user.findMany({ select: { email: true, role: true, name: true } });
    console.log('Total users in DB:', users.length);
    for (const u of users) {
      console.log('User:', u.email, 'Role:', u.role, 'Name:', u.name);
    }
  } catch (e) {
    console.error('DB query error:', e.message);
  } finally {
    await prisma.$disconnect();
  }
}
main();

