// Prueba el cambio de una sola vez en la Privacidad y los Términos guardados (encuestas): qué
// cambia, qué conserva, versión, historial y registro, que no se repita y que no toque nada si algo
// no coincide. Con el server.js real, Supabase simulado, Brevo interceptado y reloj falso.
// Uso: node probar_cambio_legal.js <carpeta server+node_modules> <carpeta de ayudantes>
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

const [carpeta, ayudantes] = process.argv.slice(2);
const jwt = require(require.resolve('jsonwebtoken', { paths: [carpeta] }));
const { crearMiniPostgrest } = require(path.join(ayudantes, 'mini_postgrest.js'));
const marca = Date.now();
const brevoLog = path.join(os.tmpdir(), 'ceq-brevo-cambio-legal-' + marca + '.log');
const relojArchivo = path.join(os.tmpdir(), 'ceq-reloj-cambio-legal-' + marca + '.json');
fs.writeFileSync(brevoLog, '');

const resultados = [];
const anotar = (nombre, ok, detalle = '') => resultados.push({ nombre, ok, detalle });
const esperar = ms => new Promise(r => setTimeout(r, ms));
let desfase = 0;
const ponerHora = isoUtc => { desfase = Date.parse(isoUtc) - Date.now(); fs.writeFileSync(relojArchivo, JSON.stringify({ desfase_ms: desfase })); };
const SECRETO = 'secreto-cambio-legal';

const db = {
  reservas: [], espacios: [{ id: 1, nombre: 'Altillo', publico: true, aviso: null }, { id: 3, nombre: 'Frente', publico: true, aviso: null }],
  meses_habilitados: [{ id: 1, anio: 2026, mes: 11, habilitado: true, abrir_en: null }],
  configuracion: [{ clave: 'version_sesiones', valor: '1' }, { clave: 'copia_mensual_enviada', valor: '2026-11' }],
  registro_actividad: [], reportes_errores: [], bloqueos: [], lista_espera: [], correos_pendientes: []
};
const mini = crearMiniPostgrest(db, {
  unicas: { configuracion: [['clave']] },
  porDefecto: {
    registro_actividad: () => ({ creado_en: new Date(Date.now() + desfase).toISOString() }),
    correos_pendientes: () => ({ intentos: 0, creado_en: new Date(Date.now() + desfase).toISOString(), reclamado_hasta: null, ultimo_error: null, enviado_en: null })
  }
});

async function arrancar() {
  const hijo = spawn(process.execPath, ['--require', path.join(ayudantes, 'reloj_falso.js'), '--require', path.join(ayudantes, 'interceptar_brevo.js'), path.join(carpeta, 'server.js')], {
    cwd: carpeta,
    env: { ...process.env, PORT: '4013', SUPABASE_URL: 'http://127.0.0.1:54353', SUPABASE_KEY: 'x', BREVO_API_KEY: 'x', JWT_SECRET: SECRETO,
      ADMIN_PASSWORD_HASH: 'x', EMAIL_MODERADOR: '', BREVO_LOG: brevoLog, RELOJ_FALSO: relojArchivo, INTERVALO_TAREAS_MS: '600000', INTERVALO_COLA_CORREOS_MS: '300',
      NODE_ENV: 'development', NODE_OPTIONS: '' }
  });
  let salida = ''; hijo.stdout.on('data', d => salida += d); hijo.stderr.on('data', d => salida += d);
  for (let i = 0; i < 600 && !salida.includes('Servidor corriendo'); i++) await esperar(100);
  if (!salida.includes('Servidor corriendo')) throw new Error('No arrancó:\n' + salida);
  hijo.salida = () => salida;
  return hijo;
}
const API = 'http://127.0.0.1:4013';
let ipN = 1;
async function pedir(metodo, ruta, cuerpo, rol) {
  const headers = { 'content-type': 'application/json', 'cf-connecting-ip': `192.0.2.${ipN++ % 250}` };
  if (rol) {
    const ahora = Math.floor((Date.now() + desfase) / 1000);
    const token = jwt.sign({ adminId: 'admin', rol, v: 1, iat: ahora, exp: ahora + 3600 }, SECRETO, { algorithm: 'HS256' });
    Object.assign(headers, { cookie: `admin_token=${token}; csrf_token=csrf`, 'x-csrf-token': 'csrf' });
  }
  const res = await fetch(API + ruta, { method: metodo, headers, body: cuerpo ? JSON.stringify(cuerpo) : undefined });
  const texto = await res.text();
  let datos = {};
  try { datos = JSON.parse(texto); } catch (e) { datos = { texto }; }
  return { status: res.status, datos };
}
const DEFECTO = require(path.join(carpeta, 'legal-por-defecto.json'));
const PROPIO_INTRO = 'Texto propio de la introducción que se tiene que conservar.';
const PROPIO_ARTICULO = 'Párrafo propio del artículo 2 que se tiene que conservar.';
const RESUMEN = 'Se agregan las encuestas de opinión anónimas, se actualiza la dirección del sitio y se quita la mención a las tipografías de Google.';
// Un documento "guardado": el de siempre con otra versión y algún texto propio
function guardado(clave, version) {
  const d = structuredClone(DEFECTO[clave]);
  d.version = version;
  d.intro += `\n\n${PROPIO_INTRO}`;
  d.articulos[1].texto += `\n\n${PROPIO_ARTICULO}`;
  d.historial = [{ version: '1.0', vigente_desde: '2026-01-01', reemplazada_en: '2026-10-01', resumen: 'Versión vieja', contenido: { intro: d.intro, articulos: d.articulos, plantillas: d.plantillas } }];
  return d;
}
const BASE = structuredClone(db.configuracion);
function sembrar(privacidad, terminos) {
  db.configuracion = structuredClone(BASE);
  if (privacidad) db.configuracion.push({ clave: 'legal_privacidad', valor: JSON.stringify(privacidad) });
  if (terminos) db.configuracion.push({ clave: 'legal_terminos', valor: JSON.stringify(terminos) });
  db.registro_actividad.length = 0;
  mini.pedidos.length = 0;
}
const fila = clave => (db.configuracion.find(f => f.clave === `legal_${clave}`) || {}).valor;
const doc = clave => JSON.parse(fila(clave));
const art = (d, n) => d.articulos.find(a => a.titulo.startsWith(`Artículo ${n}.`)).texto;
const escrituras = () => mini.pedidos.filter(x => x.metodo !== 'GET' && x.tabla === 'configuracion' && x.cuerpo.includes('legal_'));

// Arranca, deja que el cambio termine, corre las comprobaciones y apaga
async function conServidor(comprobar) {
  const hijo = await arrancar();
  try {
    await esperar(1500);
    await comprobar(hijo);
  } finally {
    hijo.kill();
    await esperar(500);
  }
}

(async () => {
  await new Promise(ok => mini.servidor.listen(54353, '127.0.0.1', ok));
  ponerHora('2026-12-31T13:00:00Z'); // 31/12/2026, 10:00 en Paraguay

  // ===== Privacidad 1.3 y Términos 1.4 guardados =====
  const privacidad = guardado('privacidad', '1.3'), terminos = guardado('terminos', '1.4');
  sembrar(privacidad, terminos);
  let despues;
  await conServidor(async () => {
    const p = doc('privacidad'), t = doc('terminos');
    const l3 = art(p, 3).split('\n'), l4 = art(p, 4).split('\n'), l10 = art(p, 10).split('\n');
    const tras = (lineas, anterior, nueva) => lineas[lineas.findIndex(l => l.startsWith(anterior)) + 1].startsWith(nueva);
    anotar('Privacidad: dirección en la introducción y puntos nuevos en los artículos 3, 4 y 10', p.intro.includes('**ceq-una.com/reservas**') && !p.intro.includes('reservas.ceq-una.com') &&
      tras(l3, 'f) ', 'g) **Encuestas de opinión:**') && tras(l4, 'f) ', 'g) Conocer la opinión') && tras(l10, 'e) ', 'f) **Encuestas de opinión:**'), '');
    anotar('...Google sin las tipografías (art. 9) y el art. 13 sin el 13.3, con la frase de las encuestas', art(p, 9).includes('Google (planilla interna y copias de seguridad) y UptimeRobot') &&
      !art(p, 13).includes('Únicamente') && /\. Guardan en el navegador.*para no repetirlo\. También guardan .*mostrársela\.\n\n13\.2\./.test(art(p, 13)) && !art(p, 13).includes('13.3.') && !/\n\n\n|\n$/.test(art(p, 13)), art(p, 13));
    anotar('...conserva los textos propios', p.intro.includes(PROPIO_INTRO) && art(p, 2).includes(PROPIO_ARTICULO), '');
    const h = p.historial[0];
    anotar('...versión 1.4 vigente desde hoy, con la 1.3 y su texto en el historial', p.version === '1.4' && p.vigente_desde === '2026-12-31' && p.historial.length === 2 &&
      h.version === '1.3' && h.vigente_desde === privacidad.vigente_desde && h.reemplazada_en === '2026-12-31' && h.resumen === RESUMEN &&
      h.contenido.intro === privacidad.intro && JSON.stringify(h.contenido.articulos) === JSON.stringify(privacidad.articulos) && p.historial[1].version === '1.0', JSON.stringify([p.version, p.vigente_desde, h.version, h.reemplazada_en]));
    anotar('Términos: dirección corregida en la introducción y el artículo 1, con los textos propios', t.intro.includes('**ceq-una.com/reservas**') && art(t, 1).includes('el sitio web ceq-una.com/reservas,') &&
      !(t.intro + art(t, 1)).includes('reservas.ceq-una.com') && t.intro.includes(PROPIO_INTRO) && art(t, 2).includes(PROPIO_ARTICULO), '');
    anotar('...misma versión, fecha e historial', t.version === '1.4' && t.vigente_desde === terminos.vigente_desde && JSON.stringify(t.historial) === JSON.stringify(terminos.historial), `${t.version} ${t.vigente_desde}`);
    const a = db.registro_actividad;
    anotar('El registro de actividad anota la publicación y la corrección', a.length === 2 && a.every(x => x.rol === 'sistema') &&
      a.some(x => x.accion === 'Publicó Política de privacidad v1.4' && x.detalle === `vigente desde el 31/12/2026 · ${RESUMEN}`) &&
      a.some(x => x.accion === 'Corrigió Términos y condiciones' && x.detalle === 'v1.4'), JSON.stringify(a));
    const pp = await pedir('GET', '/api/legal/privacidad'), pt = await pedir('GET', '/api/legal/terminos');
    anotar('Las páginas (/api/legal) muestran los textos nuevos', pp.datos.version === '1.4' && pp.datos.html.includes('Encuestas de opinión') && !pp.datos.html.includes('13.3.') &&
      pt.datos.version === '1.4' && pt.datos.html.includes('ceq-una.com/reservas') && !pt.datos.html.includes('reservas.ceq-una.com'), `${pp.datos.version} ${pt.datos.version}`);
    despues = [fila('privacidad'), fila('terminos')];
  });
  db.registro_actividad.length = 0;
  mini.pedidos.length = 0;
  await conServidor(async hijo => {
    anotar('Un segundo arranque no cambia nada ni da errores', fila('privacidad') === despues[0] && fila('terminos') === despues[1] && escrituras().length === 0 &&
      db.registro_actividad.length === 0 && !hijo.salida().includes('No se pudo aplicar'), hijo.salida());
  });

  // ===== Sin filas legales =====
  sembrar(null, null);
  await conServidor(async () => {
    anotar('Sin textos guardados no escribe nada', escrituras().length === 0 && !fila('privacidad') && !fila('terminos') && db.registro_actividad.length === 0, JSON.stringify(escrituras()));
  });

  // ===== Otra versión =====
  sembrar(guardado('privacidad', '1.5'), guardado('terminos', '1.5'));
  const otras = [fila('privacidad'), fila('terminos')];
  await conServidor(async () => {
    anotar('Con otra versión no toca nada', fila('privacidad') === otras[0] && fila('terminos') === otras[1] && escrituras().length === 0 && db.registro_actividad.length === 0, '');
  });

  // ===== Falta un ancla en la Privacidad =====
  const rota = guardado('privacidad', '1.3');
  const a9 = rota.articulos.find(a => a.titulo.startsWith('Artículo 9.'));
  a9.texto = a9.texto.replace('y tipografías del sitio', 'y letras');
  sembrar(rota, guardado('terminos', '1.4'));
  const rotaTexto = fila('privacidad');
  await conServidor(async hijo => {
    const t = await pedir('GET', '/api/legal/terminos'), p = await pedir('GET', '/api/legal/privacidad');
    anotar('Si falta un ancla, la Privacidad queda intacta y se avisa cuál', fila('privacidad') === rotaTexto && /No se pudo aplicar.*Política de privacidad.*Artículo 9\..*tipografías del sitio/.test(hijo.salida()) &&
      db.registro_actividad.every(x => !x.accion.includes('privacidad')), hijo.salida());
    anotar('...los Términos sí se corrigen y el servidor sigue funcionando', doc('terminos').intro.includes('ceq-una.com/reservas') && t.status === 200 && p.status === 200 && p.datos.version === '1.3', `${t.status} ${p.status} ${p.datos.version}`);
  });

  mini.servidor.close();
  const ok = resultados.filter(x => x.ok).length;
  resultados.forEach(x => console.log(`${x.ok ? 'OK  ' : 'FALLA'} ${x.nombre}${x.ok ? '' : '  ->  ' + x.detalle}`));
  console.log(`\n${ok}/${resultados.length} pruebas correctas`);
  process.exit(ok === resultados.length ? 0 : 1);
})().catch(e => { console.error(e); process.exit(1); });
