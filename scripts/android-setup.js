// Roda automaticamente depois de "npx cap sync": aplica ícone, nome do app e permissões no projeto Android
const fs = require('fs'), path = require('path');
const res = path.join(__dirname, '..', 'android', 'app', 'src', 'main', 'res');
const src = path.join(__dirname, '..', 'icons', 'res');
if (!fs.existsSync(res)) { console.log('[jc] pasta android ainda não existe'); process.exit(0); }
const copy = (a, b) => { for (const f of fs.readdirSync(a)) { const s = path.join(a, f), d = path.join(b, f); if (fs.statSync(s).isDirectory()) { fs.mkdirSync(d, { recursive: true }); copy(s, d); } else fs.copyFileSync(s, d); } };
copy(src, res);
const strings = path.join(res, 'values', 'strings.xml');
if (fs.existsSync(strings)) fs.writeFileSync(strings, fs.readFileSync(strings, 'utf8')
  .replace(/<string name="app_name">.*?<\/string>/, '<string name="app_name">BBX</string>')
  .replace(/<string name="title_activity_main">.*?<\/string>/, '<string name="title_activity_main">BBX</string>'));
const man = path.join(res, '..', 'AndroidManifest.xml');
let m = fs.readFileSync(man, 'utf8');
for (const p of ['ACCESS_FINE_LOCATION', 'ACCESS_COARSE_LOCATION', 'CAMERA'])
  if (!m.includes(`android.permission.${p}"`)) m = m.replace('<application', `<uses-permission android:name="android.permission.${p}" />\n    <application`);
// "Abrir com BBX": recebe arquivos do WhatsApp / gerenciador de arquivos (GTM, KMZ, KML, GPX, FIT, PDF, .furos)
if (!m.includes('bbx-open-file')) m = m.replace('</activity>', `    <!-- bbx-open-file -->
            <intent-filter>
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="content" />
                <data android:scheme="file" />
                <data android:mimeType="*/*" />
            </intent-filter>
        </activity>`);
fs.writeFileSync(man, m);
console.log('[jc] ícone, nome e permissões aplicados');
