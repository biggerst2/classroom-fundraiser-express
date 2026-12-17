// db.js
const Database = require('better-sqlite3');
const db = new Database(process.env.DB_PATH || 'data.sqlite');

// Create tables if not exist (schema restored from the project's earlier db.js;
// the later file had replaced it with a placeholder)
db.exec(`
    CREATE TABLE IF NOT EXISTS organizations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        shop TEXT NOT NULL,
        name TEXT NOT NULL,
        leader_email TEXT,
        invite_token TEXT UNIQUE NOT NULL,
        created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS classes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        organization_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        leader_email TEXT NOT NULL,
        invite_token TEXT UNIQUE NOT NULL,
        admin_token TEXT UNIQUE NOT NULL,
        admin_password TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (organization_id) REFERENCES organizations(id)
    );
    CREATE TABLE IF NOT EXISTS students (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        organization_id INTEGER NOT NULL,
        class_id INTEGER,
        student_name TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (organization_id) REFERENCES organizations(id),
        FOREIGN KEY (class_id) REFERENCES classes(id)
    );
    CREATE TABLE IF NOT EXISTS sales (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        student_id INTEGER NOT NULL,
        product TEXT NOT NULL,
        quantity INTEGER NOT NULL,
        amount REAL NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (student_id) REFERENCES students(id)
    );
`);

// Migrate the database structure if needed
const studentCols = db.prepare('PRAGMA table_info(students)').all();
if (!studentCols.find(c => c.name === 'class_id')) {
    db.exec('ALTER TABLE students ADD COLUMN class_id INTEGER');
}
if (!studentCols.find(c => c.name === 'password')) {
    db.exec('ALTER TABLE students ADD COLUMN password TEXT');
}
const orgCols = db.prepare('PRAGMA table_info(organizations)').all();
if (!orgCols.find(c => c.name === 'leader_email')) {
    db.exec('ALTER TABLE organizations ADD COLUMN leader_email TEXT');
}
const classCols = db.prepare('PRAGMA table_info(classes)').all();
if (!classCols.find(c => c.name === 'admin_password')) {
    db.exec('ALTER TABLE classes ADD COLUMN admin_password TEXT');
}
if (!classCols.find(c => c.name === 'drive_file_id')) {
    db.exec('ALTER TABLE classes ADD COLUMN drive_file_id TEXT');
}
const salesCols = db.prepare('PRAGMA table_info(sales)').all();
if (!salesCols.find(c => c.name === 'buyer')) {
    db.exec('ALTER TABLE sales ADD COLUMN buyer TEXT');
}
if (!salesCols.find(c => c.name === 'size')) {
    db.exec('ALTER TABLE sales ADD COLUMN size TEXT');
}

module.exports = {
    createOrganization({ shop, name, email, token, now }) {
        if (!token) {
            token = Math.random().toString(36).slice(2, 10);
        }
        const stmt = db.prepare(`
            INSERT INTO organizations (shop, name, leader_email, invite_token, created_at)
            VALUES (?, ?, ?, ?, ?)
        `);
        const info = stmt.run(shop, name, email || '', token, now);
        return info.lastInsertRowid;
    },
    getOrganizationByName(shop, name) {
        return db.prepare(`SELECT * FROM organizations WHERE shop = ? AND name = ?`).get(shop, name);
    },
    getOrganizationById(id) {
        return db.prepare(`SELECT * FROM organizations WHERE id = ?`).get(id);
    },
    getOrganizationByToken(token) {
        return db.prepare(`SELECT * FROM organizations WHERE invite_token = ?`).get(token);
    },
    createClass({ organization_id, name, leader_email, invite_token, admin_token, admin_password, now }) {
        const stmt = db.prepare(`
            INSERT INTO classes (organization_id, name, leader_email, invite_token, admin_token, admin_password, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
        `);
        const info = stmt.run(organization_id, name, leader_email, invite_token, admin_token, admin_password, now);
        return info.lastInsertRowid;
    },
    getClassById(id) {
        return db.prepare(`SELECT * FROM classes WHERE id = ?`).get(id);
    },
    getClassByInviteToken(token) {
        return db.prepare(`SELECT * FROM classes WHERE invite_token = ?`).get(token);
    },
    // Class by admin login (plain-text password in this prototype; hash it in production)
    getClassByCredentials({ email, password, shop }) {
        return db.prepare(`
            SELECT c.* FROM classes c
            JOIN organizations o ON c.organization_id = o.id
            WHERE o.shop = ? AND c.leader_email = ? AND c.admin_password = ?
        `).get(shop, email, password);
    },
    // Class by name within an organisation (case-insensitive)
    getClassByName({ organization_id, name }) {
        return db.prepare(`
            SELECT * FROM classes 
            WHERE organization_id = ? AND LOWER(name) = LOWER(?)
        `).get(organization_id, name);
    },
    // Class by admin email within a shop (case-insensitive)
    getClassByEmail({ shop, email }) {
        return db.prepare(`
            SELECT c.* FROM classes c
            JOIN organizations o ON c.organization_id = o.id
            WHERE o.shop = ? AND LOWER(c.leader_email) = LOWER(?)
        `).get(shop, email);
    },
    addStudent({ organization_id, class_id, student_name, password, now }) {
        if (class_id) {
            const stmt = db.prepare(`
                INSERT INTO students (organization_id, class_id, student_name, password, created_at)
                VALUES (?, ?, ?, ?, ?)
            `);
            return stmt.run(organization_id, class_id, student_name, password || '', now);
        } else {
            const stmt = db.prepare(`
                INSERT INTO students (organization_id, student_name, password, created_at)
                VALUES (?, ?, ?, ?)
            `);
            return stmt.run(organization_id, student_name, password || '', now);
        }
    },
    getStudentById(id) {
        return db.prepare(`SELECT * FROM students WHERE id = ?`).get(id);
    },
    // Student by name within a class (or organisation if no class), case-insensitive
    getStudentByName({ organization_id, class_id, student_name }) {
        if (class_id) {
            return db.prepare(`
                SELECT * FROM students 
                WHERE class_id = ? AND LOWER(student_name) = LOWER(?)
            `).get(class_id, student_name);
        } else {
            return db.prepare(`
                SELECT * FROM students 
                WHERE organization_id = ? AND class_id IS NULL AND LOWER(student_name) = LOWER(?)
            `).get(organization_id, student_name);
        }
    },
    addSale({ student_id, product, quantity, amount, buyer, size, now }) {
        const stmt = db.prepare(`
            INSERT INTO sales (student_id, product, quantity, amount, buyer, size, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
        `);
        return stmt.run(student_id, product, quantity, amount, buyer || '', size || '', now);
    },
    getSaleById(id) {
        return db.prepare(`SELECT * FROM sales WHERE id = ?`).get(id);
    },
    listStudents(orgId) {
        return db.prepare(`SELECT * FROM students WHERE organization_id = ? ORDER BY id DESC`).all(orgId);
    },
    listStudentsByClass(classId) {
        return db.prepare(`SELECT * FROM students WHERE class_id = ? ORDER BY id DESC`).all(classId);
    },
    listSales(orgId) {
        return db.prepare(`
            SELECT s.*, st.student_name
            FROM sales s JOIN students st ON s.student_id = st.id
            WHERE st.organization_id = ?
            ORDER BY s.id DESC
        `).all(orgId);
    },
    listSalesByClass(classId) {
        return db.prepare(`
            SELECT s.*, st.student_name
            FROM sales s JOIN students st ON s.student_id = st.id
            WHERE st.class_id = ?
            ORDER BY s.id DESC
        `).all(classId);
    },
    listAllSales() {
        return db.prepare(`
            SELECT o.name AS organization_name, st.student_name, s.product, s.quantity, s.amount, s.buyer, s.size, s.created_at
            FROM sales s
            JOIN students st ON s.student_id = st.id
            JOIN organizations o ON st.organization_id = o.id
            ORDER BY s.id DESC
        `).all();
    },
    updateClassFileId(classId, fileId) {
        return db.prepare(`UPDATE classes SET drive_file_id = ? WHERE id = ?`).run(fileId, classId);
    },
    deleteStudent(id) {
        db.prepare(`DELETE FROM sales WHERE student_id = ?`).run(id);
        return db.prepare(`DELETE FROM students WHERE id = ?`).run(id);
    },
    deleteSale(id) {
        return db.prepare(`DELETE FROM sales WHERE id = ?`).run(id);
    }
};
