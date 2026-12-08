import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import dotenv from "dotenv";
import fs from "fs";
import path from "path";

dotenv.config();

const caCertificate = process.env.DATABASE_CA_CERT
    ? process.env.DATABASE_CA_CERT.replace(/\\n/g, "\n")
    : fs.readFileSync(
        path.join(process.cwd(), "certs", "ca.pem"),
        "utf8"
    );

const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: {
        ca: caCertificate,
        rejectUnauthorized: true,
    },
});

export const db = drizzle(pool);
export default pool;
