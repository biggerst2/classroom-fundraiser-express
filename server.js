// server.js
const express = require('express');
const bodyParser = require('body-parser');
const cookieParser = require('cookie-parser');
const session = require('express-session');
const nodemailer = require('nodemailer');
const { customAlphabet } = require('nanoid');
const fs = require('fs');
const path = require('path');
// Google API client
const { google } = require('googleapis');

const {
  createOrganization,
  getOrganizationByName,
  getOrganizationById,
  getOrganizationByToken,
  createClass,
  getClassById,
  getClassByInviteToken,
  getClassByCredentials,
  getClassByName,
  getClassByEmail,
  addStudent,
  getStudentById,
  getStudentByName,
  addSale,
  getSaleById,
  listStudents,
  listStudentsByClass,
  listSales,
  listSalesByClass,
  listAllSales,
  updateClassFileId,
  deleteStudent,
  deleteSale
} = require('./db');

const app = express();
app.use(bodyParser.urlencoded({ extended: false }));
app.use(bodyParser.json());
app.use(cookieParser());
app.use(session({
  secret: process.env.SESSION_SECRET || 'replace-with-a-strong-secret', // set SESSION_SECRET in production
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true }
}));

// Serve static images from assets/ (not included in the repository)
app.use('/assets', express.static(path.join(__dirname, 'assets')));

// Trust the proxy (correct host/protocol behind a hosting proxy)
app.set('trust proxy', 1);

// Base-URL helper for absolute links
function getBaseUrl(req) {
  const proto = (req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0];
  const host = req.headers['x-forwarded-host'] || req.get('host');
  return `${proto}://${host}`;
}

// Simple templating (layout + view)
function render(viewName, vars = {}) {
  const layout = fs.readFileSync(path.join(__dirname, 'views', 'layout.html'), 'utf8');
  const view = fs.readFileSync(path.join(__dirname, 'views', `${viewName}.html`), 'utf8');
  const html = layout.replace('{{TITLE}}', vars.TITLE || '').replace('{{BODY}}', view);
  return html.replace(/\{\{([A-Z0-9_]+)\}\}/g, (_, k) => vars[k] ?? '');
}

// Global LOGO_URL (points at an image file in assets/)
const LOGO_URL = process.env.LOGO_URL || '/assets/logo.png';
// Helper so LOGO_URL is always injected into page variables
function renderPage(viewName, vars = {}) {
  return render(viewName, { LOGO_URL, ...vars });
}

// ---------- Email (SMTP) ----------
const transporter = nodemailer.createTransport({
  host: process.env.SMTP_HOST || 'smtp.mailtrap.io',
  port: Number(process.env.SMTP_PORT || 587),
  secure: (process.env.SMTP_SECURE || 'false') === 'true',
  auth: (process.env.SMTP_USER && process.env.SMTP_PASS) ? {
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS
  } : undefined
});
// Verify the mail transporter at server start
(async () => {
  try {
    await transporter.verify();
    console.log('SMTP OK: transporter verifierad');
  } catch (e) {
    console.error('SMTP FEL:', e.message);
  }
})();

async function sendAdminCredentialsEmail({ toEmail, password, orgName, className, absAdminUrl, absInviteUrl }) {
  const from = process.env.SMTP_FROM || '"Example Shop" <no-reply@example.com>';
  const mailOptions = {
    from,
    to: toEmail,
    subject: 'Admininloggning & länkar – Example Shop',
    text:
`Hej!

Du är administratör för ${className} (${orgName}).

INLOGGNING
E-post: ${toEmail}
Lösenord: ${password}
Admin: ${absAdminUrl}

DELA MED ELEVER/FÖRÄLDRAR
Inbjudningslänk: ${absInviteUrl}

Tips:
• Kolla även skräppost.
• Spara detta mejl.
• Behöver du byta lösenord? Svara på detta mejl.

Hälsningar,
Example Shop`
  };
  try {
    await transporter.sendMail(mailOptions);
    return true;
  } catch (err) {
    console.error('Kunde inte skicka admin-e-post:', err.message);
    return false;
  }
}

// ---------- ID generation ----------
const nanoid = customAlphabet('123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz', 22);
const nanoidShort = customAlphabet('123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz', 8);

// ---------- Google Drive & Sheets integration ----------
// Google auth with a service account and API clients for Drive/Sheets.
// The key file path comes from GOOGLE_APPLICATION_CREDENTIALS; no key is included.
const auth = new google.auth.GoogleAuth({
  keyFile: process.env.GOOGLE_APPLICATION_CREDENTIALS,
  scopes: ['https://www.googleapis.com/auth/drive', 'https://www.googleapis.com/auth/spreadsheets']
});
const driveService = google.drive({ version: 'v3', auth });
const sheetsService = google.sheets({ version: 'v4', auth });

// Helper: create a Google Spreadsheet for a new class
async function createSpreadsheetForClass(orgName, className) {
  try {
    // Create an empty Google Spreadsheet on Drive
    const fileMetadata = {
      name: `${className} – ${orgName} (Försäljning)`,
      mimeType: 'application/vnd.google-apps.spreadsheet'
    };
    const driveRes = await driveService.files.create({ resource: fileMetadata });
    const fileId = driveRes.data.id;
    console.log(`Google Sheet skapad (id=${fileId}) för ${className}/${orgName}`);
    // Write column headers in the first row
    const headerValues = [["Datum", "Elev", "Produkt", "Storlek", "Köpare", "Antal", "Belopp (kr)"]];
    await sheetsService.spreadsheets.values.append({
      spreadsheetId: fileId,
      range: 'Sheet1!A1:G1',
      valueInputOption: 'RAW',
      requestBody: { values: headerValues }
    });
    return fileId;
  } catch (err) {
    console.error('Misslyckades skapa kalkylark:', err.message);
    return null;
  }
}

// Timers for automatic deletion of inactive classes
const deletionTimers = {};

// ---------- Redirect for old links (/apps/klass/*) ----------
app.get(['/apps/klass', '/apps/klass/*'], (req, res) => {
  const rest = req.path.replace(/^\/apps\/klass/, '') || '/setup';
  const qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
  res.redirect(301, `/proxy${rest}${qs}`);
});

// ---------- Health-check ----------
app.get('/health', (_, res) => res.send('ok'));

// ---------- Step 1 (organisation) ----------
app.get('/proxy/setup', (req, res) => {
  const shop = (req.query.shop || '').toString();
  const html = renderPage('setup_org', { TITLE: 'Starta insamling', SHOP: shop });
  res.set('Content-Type', 'text/html; charset=utf-8').send(html);
});

app.post('/proxy/setup/org', (req, res) => {
  const shop = (req.body.shop || '').toString();
  const orgName = (req.body.org_name || '').toString().trim();
  if (!orgName) return res.status(400).send('Saknar organisationsnamn');
  const html = renderPage('setup_class', { TITLE: 'Starta insamling', SHOP: shop, ORG_NAME: orgName });
  res.set('Content-Type', 'text/html; charset=utf-8').send(html);
});

// ---------- Step 2 (class/team) ----------
app.post('/proxy/setup/class', (req, res) => {
  const shop = (req.body.shop || '').toString();
  const orgName = (req.body.org_name || '').toString().trim();
  const className = (req.body.class_name || '').toString().trim();
  if (!orgName || !className) return res.status(400).send('Saknas organisationsnamn eller klassnamn');
  const html = renderPage('setup_email', { TITLE: 'Starta insamling', SHOP: shop, ORG_NAME: orgName, CLASS_NAME: className });
  res.set('Content-Type', 'text/html; charset=utf-8').send(html);
});

// ---------- Step 3 (email) -> create class + email the admin ----------
app.post('/proxy/organizations', async (req, res) => {
  const shop = (req.body.shop || '').toString();
  const orgName = (req.body.org_name || '').toString().trim();
  const className = (req.body.class_name || '').toString().trim();
  const email = (req.body.email || '').toString().trim();
  if (!orgName || !className || !email) {
    return res.status(400).send('Saknas organisationsnamn, klass eller e-post');
  }
  // Check whether the email is already admin of a class (within the same shop)
  if (getClassByEmail({ shop, email })) {
    return res.status(400).send('E-postadressen är redan kopplad till en klass');
  }
  let org = getOrganizationByName(shop, orgName);
  let orgId;
  const now = new Date().toISOString();
  if (org) {
    orgId = org.id;
  } else {
    const orgInviteToken = nanoid();
    orgId = createOrganization({ shop, name: orgName, email, token: orgInviteToken, now });
    org = getOrganizationById(orgId);
  }
  // Check whether the class name already exists in the organisation (case-insensitive)
  if (getClassByName({ organization_id: orgId, name: className })) {
    return res.status(400).send('Detta klass-/lagsnamn är redan registrerat');
  }

  const inviteToken = nanoid();
  const adminToken = nanoid();          // (unused, for later)
  const adminPassword = nanoidShort();  // NOTE: should be hashed in production
  const classId = createClass({
    organization_id: orgId,
    name: className,
    leader_email: email,
    invite_token: inviteToken,
    admin_token: adminToken,
    admin_password: adminPassword,
    now
  });
  // Create a Google Drive spreadsheet for the class
  let fileId = await createSpreadsheetForClass(org.name, className);
  if (fileId) {
    updateClassFileId(classId, fileId);
  }

  // Schedule deletion of the spreadsheet if no sale happens within 14 days
  deletionTimers[classId] = setTimeout(async () => {
    const noSales = listSalesByClass(classId).length === 0;
    if (noSales) {
      try {
        if (fileId) await driveService.files.delete({ fileId });
        updateClassFileId(classId, null);
        console.log(`Kalkylark för klass ${classId} (${className}) togs bort pga inaktivitet (>14 dagar utan försäljning)`);
      } catch (err) {
        console.error('Misslyckades ta bort inaktiv klass fil:', err.message);
      }
    }
    delete deletionTimers[classId];
  }, 14 * 24 * 60 * 60 * 1000); // 14 days

  const baseUrl = getBaseUrl(req);
  const absInviteUrl = `${baseUrl}/proxy/join?token=${inviteToken}`;
  const absAdminUrl  = `${baseUrl}/proxy/admin`;

  // Send the admin login email
  const mailed = await sendAdminCredentialsEmail({
    toEmail: email,
    password: adminPassword,
    orgName,
    className,
    absAdminUrl,
    absInviteUrl
  });
  // Show the done page with links (if email delivery failed, the password is shown on the page)
  const html = renderPage('setup_done', {
    TITLE: 'Länkar skapade',
    INVITE_URL: absInviteUrl,
    ADMIN_URL: absAdminUrl,
    ORG_NAME: `${className} – ${orgName}`,
    ADMIN_PASSWORD: mailed ? '' : adminPassword
  });
  res.set('Content-Type', 'text/html; charset=utf-8').send(html);
});

// ---------- Student: join a class ---------- 
app.get('/proxy/join', (req, res) => {
  const token = (req.query.token || '').toString();
  if (!token) return res.status(400).send('Länk saknar token');

  let cls = getClassByInviteToken(token);
  let org;
  if (cls) {
    // Found a class for the token
    org = getOrganizationById(cls.organization_id);
    if (!org) return res.status(404).send('Ogiltig eller föråldrad länk');
    // If the student already has a cookie for this class, go straight to the sales page
    const existingStudentId = req.cookies.student_id;
    if (existingStudentId) {
      const existingStudent = getStudentById(existingStudentId);
      if (existingStudent && existingStudent.class_id === cls.id) {
        return res.redirect('/proxy/sales');
      }
    }
  } else {
    // The token may belong to an organisation (older link)
    org = getOrganizationByToken(token);
    if (!org) return res.status(404).send('Ogiltig eller föråldrad länk');
    cls = { name: org.name }; // fallback: use the org name as "class name"
    // Check the cookie for org tokens too (if the student's organization_id matches)
    const existingStudentId = req.cookies.student_id;
    if (existingStudentId) {
      const existingStudent = getStudentById(existingStudentId);
      if (existingStudent && existingStudent.organization_id === org.id) {
        return res.redirect('/proxy/sales');
      }
    }
  }

  const html = renderPage('join', {
    TITLE: `Gå med i ${cls.name}`,
    ORG_NAME: org.name,
    CLASS_NAME: cls.name,
    TOKEN: token
  });
  res.set('Content-Type', 'text/html; charset=utf-8').send(html);
});

app.post('/proxy/join', (req, res) => {
  const token = (req.body.token || '').toString();
  const studentName = (req.body.student_name || '').toString().trim();
  const password = (req.body.password || '').toString();
  if (!token || !studentName || !password) {
    return res.status(400).send('Saknas uppgifter');
  }

  let cls = getClassByInviteToken(token);
  let org;
  if (cls) {
    org = getOrganizationById(cls.organization_id);
    if (!org) return res.status(404).send('Ogiltig länk');
  } else {
    org = getOrganizationByToken(token);
    if (!org) return res.status(404).send('Ogiltig länk');
  }

  // Check whether a student with this name is already registered
  let existingStudent;
  if (cls) {
    existingStudent = getStudentByName({ organization_id: cls.organization_id, class_id: cls.id, student_name: studentName });
  } else {
    existingStudent = getStudentByName({ organization_id: org.id, class_id: null, student_name: studentName });
  }
  if (existingStudent) {
    // Student exists
    if (existingStudent.password && existingStudent.password !== '') {
      if (password !== existingStudent.password) {
        return res.status(401).send('Fel lösenord'); // existing password does not match
      }
      // Correct password: log in
    } else {
      // No password yet (student created before passwords existed): set it now
      existingStudent.password = password;
      // Update in the database
      addStudent({
        organization_id: existingStudent.organization_id,
        class_id: existingStudent.class_id,
        student_name: existingStudent.student_name,
        password: password,
        now: existingStudent.created_at
      });
      console.log(`Lösenord satt för befintlig elev ${existingStudent.student_name}`);
    }
    // Set the cookie and send the student to the sales page
    res.cookie('student_id', existingStudent.id, { httpOnly: true });
    return res.redirect('/proxy/sales');
  }

  // Otherwise: create a new student row
  const now = new Date().toISOString();
  let info;
  if (cls) {
    info = addStudent({ organization_id: cls.organization_id, class_id: cls.id, student_name: studentName, password, now });
  } else {
    info = addStudent({ organization_id: org.id, class_id: null, student_name: studentName, password, now });
  }
  const newStudentId = info.lastInsertRowid;
  res.cookie('student_id', newStudentId, { httpOnly: true });
  // Straight on to the sales registration page
  return res.redirect('/proxy/sales');
});

// ---------- Student: register a sale ----------
app.get('/proxy/sales', (req, res) => {
  const studentId = req.cookies.student_id;
  if (!studentId) return res.status(401).send('Du behöver först gå med i en klass via länken.');
  const student = getStudentById(studentId);
  if (!student) return res.status(404).send('Ogiltig elev');
  // Product and size lists for the form
  const products = [
    { name: 'T-shirt (3 pack)', price: 400 },
    { name: 'Bambu Strumpor (3 pack, långa)', price: 250 },
    { name: 'Bambu Strumpor (3 pack, ankel)', price: 250 },
    { name: 'Bambu Boxers (3 pack)', price: 350 }
  ];
  const sizes = ['One Size', 'XS', 'S', 'M', 'L', 'XL', 'XXL'];
  const productOptions = products.map(p => `<option value="${p.name}">${p.name} – ${p.price} kr</option>`).join('');
  const sizeOptions = sizes.map(s => `<option value="${s}">${s}</option>`).join('');
  const html = renderPage('sales', {
    TITLE: 'Registrera försäljning',
    STUDENT_NAME: student.student_name,
    PRODUCTS: productOptions,
    SIZES: sizeOptions
  });
  res.set('Content-Type', 'text/html; charset=utf-8').send(html);
});

app.post('/proxy/sales', async (req, res) => {
  const studentId = req.cookies.student_id;
  if (!studentId) return res.status(401).send('Saknar elev (cookie)');
  const student = getStudentById(studentId);
  if (!student) return res.status(404).send('Ogiltig elev');

  const productName = (req.body.product || '').toString().trim();
  const quantity = parseInt(req.body.quantity, 10);
  const buyer = (req.body.buyer || '').toString().trim();
  const size = (req.body.size || '').toString().trim();
  // Look up the price by product name
  const priceMap = {
    'T-shirt (3 pack)': 400,
    'Bambu Strumpor (3 pack, långa)': 250,
    'Bambu Strumpor (3 pack, ankel)': 250,
    'Bambu Boxers (3 pack)': 350
  };
  const productPrice = priceMap[productName];
  const amount = productPrice ? productPrice * quantity : NaN;
  if (!productName || isNaN(quantity) || isNaN(amount) || !buyer || !size) {
    return res.status(400).send('Saknas uppgifter eller ogiltiga värden');
  }

  const now = new Date().toISOString();
  addSale({ student_id: studentId, product: productName, quantity, amount, buyer, size, now });
  // Append this sale to the class's Google Sheet
  const cls = getClassById(student.class_id || 0);
  if (cls) {
    try {
      let fileId = cls.drive_file_id;
      if (!fileId) {
        // If the spreadsheet was deleted for inactivity, create a new one now
        fileId = await createSpreadsheetForClass(getOrganizationById(cls.organization_id).name, cls.name);
        if (fileId) {
          updateClassFileId(cls.id, fileId);
          cls.drive_file_id = fileId;
        }
      }
      if (fileId) {
        const dateStr = now.split('T')[0]; // YYYY-MM-DD
        const values = [[ dateStr, student.student_name, productName, size, buyer, quantity, `${amount}` ]];
        await sheetsService.spreadsheets.values.append({
          spreadsheetId: fileId,
          range: 'Sheet1!A1:G1',
          valueInputOption: 'USER_ENTERED',
          insertDataOption: 'INSERT_ROWS',
          requestBody: { values }
        });
      }
    } catch (err) {
      console.error('Kunde inte uppdatera Google Sheet:', err.message);
    }
  }
  // A sale cancels any pending inactivity deletion timer
  if (cls && deletionTimers[cls.id]) {
    clearTimeout(deletionTimers[cls.id]);
    delete deletionTimers[cls.id];
  }

  const html = renderPage('sales_done', {
    TITLE: 'Sparat',
    STUDENT_NAME: student.student_name
  });
  res.set('Content-Type', 'text/html; charset=utf-8').send(html);
});

// ---------- Admin: login + dashboard ----------
app.get('/proxy/admin', (req, res) => {
  const shop = (req.query.shop || '').toString();
  // Not logged in: show the login form
  if (!req.session || !req.session.classId) {
    const body = `
      <div class="surface pad">
        <h1>Admin Login</h1>
        <form method="POST" action="/proxy/admin" class="stack">
          <input type="hidden" name="shop" value="${shop}">
          <div><label>E-post <input type="email" name="email" required></label></div>
          <div><label>Lösenord <input type="password" name="password" required></label></div>
          <div style="text-align:right"><button class="btn" type="submit">Logga in</button></div>
        </form>
      </div>
    `;
    const html = render('layout', { TITLE: 'Admin', BODY: body, LOGO_URL });
    return res.set('Content-Type', 'text/html; charset=utf-8').send(html);
  }

  // Logged in: show the dashboard
  const classId = req.session.classId;
  const cls = getClassById(classId);
  if (!cls) {
    req.session.destroy(() => {});
    return res.status(404).send('Klassen kunde inte hittas');
  }
  const org = getOrganizationById(cls.organization_id);
  const students = listStudentsByClass(classId);
  const sales = listSalesByClass(classId);
  // Total and the 33% share
  const total = sales.reduce((sum, r) => sum + r.amount, 0);
  const share = Math.round(total * 0.33);

  const baseUrl = getBaseUrl(req);
  const absInviteUrl = `${baseUrl}/proxy/join?token=${cls.invite_token}`;

  const body = `
    <div class="surface pad">
      <h1>${org.name} – ${cls.name} <span class="muted" style="font-size:14px">Admin</span></h1>
      <p class="muted">Dela inbjudan med laget/klassen. Du ser försäljningen uppdateras i realtid.</p>
      <div class="row" style="margin-top:12px">
        <div>
          <label>Inbjudningslänk</label>
          <code class="link">${absInviteUrl}</code>
        </div>
      </div>
      <div class="row" style="margin-top:8px">
        <button class="btn" type="button" onclick="copyText('${absInviteUrl}')">Kopiera länk</button>
        <a class="btn ghost" href="mailto:?subject=${encodeURIComponent('Insamling – inbjudan')}&body=${encodeURIComponent('Hej!\n\nAnslut via: ' + absInviteUrl + '\n\n/Hälsningar')}" target="_blank">Dela via e-post</a>
      </div>
    </div>

    <div class="spacer"></div>

    <div class="surface pad">
      <h2>Elever</h2>
      <ul>${students.length ? students.map(s => 
        `<li>${s.student_name} <form method="POST" action="/proxy/admin/remove_student" style="display:inline">
             <input type="hidden" name="student_id" value="${s.id}">
             <button class="link-btn" onclick="return confirm('Ta bort ${s.student_name}?')" style="background:none;border:none;color:#c00;cursor:pointer" title="Ta bort elev">✕</button>
           </form></li>`).join('') 
        : '<li class="muted">Inga elever ännu</li>'}</ul>
    </div>

    <div class="spacer"></div>

    <div class="surface pad">
      <h2>Försäljning</h2>
      <p style="margin:6px 0 8px 0"><strong>Totalt sålt:</strong> ${total} kr – <strong>33% till er:</strong> ${share} kr</p>
      <ul>${sales.length ? sales.map(r => 
        `<li>${r.student_name}: ${r.product}${r.size ? ' ('+r.size+')' : ''} x${r.quantity}${r.buyer ? ' till '+r.buyer : ''} (${r.amount} kr) 
             <form method="POST" action="/proxy/admin/remove_sale" style="display:inline">
               <input type="hidden" name="sale_id" value="${r.id}">
               <button class="link-btn" onclick="return confirm('Ta bort ${r.product} från ${r.student_name}?')" style="background:none;border:none;color:#c00;cursor:pointer" title="Ta bort försäljning">✕</button>
             </form>
         </li>`).join('') 
        : '<li class="muted">Ingen försäljning ännu</li>'}</ul>
      <div style="text-align:right;margin-top:8px">
        <form method="GET" action="/proxy/debug/sales">
          <button class="btn ghost" type="submit">Exportera (enkelt)</button>
        </form>
      </div>
    </div>
  `;
  const html = render('layout', { TITLE: 'Admin', BODY: body, LOGO_URL });
  res.set('Content-Type', 'text/html; charset=utf-8').send(html);
});

app.post('/proxy/admin', (req, res) => {
  const shop = (req.body.shop || '').toString();
  const email = (req.body.email || '').toString().trim();
  const password = (req.body.password || '').toString();
  if (!shop || !email || !password) return res.status(400).send('Saknas shop, e-post eller lösenord');

  const cls = getClassByCredentials({ email, password, shop });
  if (!cls) return res.status(401).send('Fel e-post eller lösenord');

  req.session.classId = cls.id;
  res.redirect('/proxy/admin');
});

// ---------- Admin: removals ----------
app.post('/proxy/admin/remove_student', (req, res) => {
  if (!req.session || !req.session.classId) return res.status(403).send('Ej behörig');
  const studentId = parseInt(req.body.student_id, 10);
  const student = getStudentById(studentId);
  if (!student) return res.status(400).send('Elev ej hittad');
  // Only students in the admin's own class may be removed
  if (student.class_id !== req.session.classId) return res.status(403).send('Otillåtet');
  deleteStudent(studentId);
  res.redirect('/proxy/admin');
});

app.post('/proxy/admin/remove_sale', (req, res) => {
  if (!req.session || !req.session.classId) return res.status(403).send('Ej behörig');
  const saleId = parseInt(req.body.sale_id, 10);
  const sale = getSaleById(saleId);
  if (!sale) return res.status(400).send('Försäljning ej hittad');
  // Check that the sale belongs to this admin's class
  const stud = getStudentById(sale.student_id);
  if (!stud || stud.class_id !== req.session.classId) return res.status(403).send('Otillåtet');
  deleteSale(saleId);
  res.redirect('/proxy/admin');
});

// ---------- Debug (all sales/students; no access control, development only) ----------
app.get('/proxy/debug/sales', (req, res) => {
  const sales = listAllSales();
  const body = `
    <h1>Alla försäljningar</h1>
    <ul>${sales.map(s => `<li>${s.organization_name} / ${s.student_name}: ${s.product} ${s.size ? '('+s.size+')' : ''} x${s.quantity} till ${s.buyer || '-'} (${s.amount} kr)</li>`).join('')}</ul>
  `;
  const html = render('layout', { TITLE: 'Försäljning', BODY: body, LOGO_URL });
  res.set('Content-Type', 'text/html; charset=utf-8').send(html);
});

app.get('/proxy/debug/students', (req, res) => {
  const token = (req.query.token || '').toString();
  if (!token) return res.status(400).send('Token saknas');
  let cls = getClassByInviteToken(token);
  let org, students;
  if (cls) {
    org = getOrganizationById(cls.organization_id);
    students = listStudentsByClass(cls.id);
    if (!org) return res.status(404).send('Ogiltig token');
  } else {
    org = getOrganizationByToken(token);
    if (!org) return res.status(404).send('Ogiltig token');
    students = listStudents(org.id);
  }
  const body = `
    <h1>Elever i ${org.name}${cls ? ' – ' + cls.name : ''}</h1>
    <ul>${students.map(s => `<li>${s.student_name} <small class="muted">${s.created_at}</small></li>`).join('')}</ul>
  `;
  const html = render('layout', { TITLE: 'Elever', BODY: body, LOGO_URL });
  res.set('Content-Type', 'text/html; charset=utf-8').send(html);
});

// ---------- Start the server ----------
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log('Server lyssnar på :' + PORT));
