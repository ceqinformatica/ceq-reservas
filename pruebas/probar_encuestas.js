// Prueba las encuestas propias (admin supremo + respuestas anónimas de la página) con el server.js
// real, Supabase simulado, Brevo interceptado y un reloj falso.
// Uso: node probar_encuestas.js <carpeta server+node_modules> <carpeta de ayudantes>
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');

const [carpeta, ayudantes] = process.argv.slice(2);
const jwt = require(require.resolve('jsonwebtoken', { paths: [carpeta] }));
const { crearMiniPostgrest } = require(path.join(ayudantes, 'mini_postgrest.js'));
const marca = Date.now();
const brevoLog = path.join(os.tmpdir(), `ceq-brevo-encuestas-${marca}.log`);
const relojArchivo = path.join(os.tmpdir(), `ceq-reloj-encuestas-${marca}.json`);
fs.writeFileSync(brevoLog, '');

const resultados = [];
const anotar = (nombre, ok, detalle = '') => resultados.push({ nombre, ok: !!ok, detalle });
const esperar = ms => new Promise(r => setTimeout(r, ms));
const hasta = async (cond, ms = 8000) => { for (let i = 0; i < ms / 50 && !cond(); i++) await esperar(50); return cond(); };
let desfase = 0;
const ponerHora = isoUtc => { desfase = Date.parse(isoUtc) - Date.now(); fs.writeFileSync(relojArchivo, JSON.stringify({ desfase_ms: desfase })); };
const ahoraFalso = () => new Date(Date.now() + desfase).toISOString();
const SECRETO = 'secreto-encuestas';

// Al principio, sin la tabla encuesta_respuestas (el servidor se publica antes de la migración)
const db = {
  reservas: [{ id: 1, espacio_id: 3, nombre_solicitante: 'Persona vieja', contacto: '0981 000 000 | v@example.com', fecha: '2026-01-10', hora_inicio: '07:00:00', hora_fin: '10:00:00', estado: 'activa', motivo: '', acompanantes: [], motivo_cancelacion: null }],
  espacios: [{ id: 1, nombre: 'Altillo', publico: false, aviso: null }, { id: 2, nombre: 'Sala', publico: false, aviso: null }, { id: 3, nombre: 'Frente', publico: true, aviso: null }],
  meses_habilitados: [], configuracion: [{ clave: 'version_sesiones', valor: '1' }],
  registro_actividad: [], lista_espera: [], bloqueos: [], reportes_errores: [], correos_pendientes: []
};
let fallarBorrado = false;
const mini = crearMiniPostgrest(db, {
  unicas: { configuracion: [['clave']], encuesta_respuestas: [['envio']] },
  porDefecto: { encuesta_respuestas: () => ({ respuestas: {}, textos: {}, creado_en: ahoraFalso() }), registro_actividad: () => ({ creado_en: ahoraFalso() }) },
  fallar: (tabla, metodo) => fallarBorrado && tabla === 'encuesta_respuestas' && metodo === 'DELETE'
});

let salida = '';
async function arrancar() {
  salida = '';
  const hijo = spawn(process.execPath, ['--require', path.join(ayudantes, 'reloj_falso.js'), '--require', path.join(ayudantes, 'interceptar_brevo.js'), path.join(carpeta, 'server.js')], {
    cwd: carpeta,
    env: { ...process.env, PORT: '4012', SUPABASE_URL: 'http://127.0.0.1:54352', SUPABASE_KEY: 'x', BREVO_API_KEY: 'x', JWT_SECRET: SECRETO, ADMIN_PASSWORD_HASH: 'x',
      EMAIL_MODERADOR: 'moderador@example.com', BREVO_LOG: brevoLog, RELOJ_FALSO: relojArchivo, INTERVALO_TAREAS_MS: '1000', INTERVALO_COLA_CORREOS_MS: '600000', NODE_OPTIONS: '' }
  });
  hijo.stdout.on('data', d => salida += d); hijo.stderr.on('data', d => salida += d);
  for (let i = 0; i < 600 && !salida.includes('Servidor corriendo'); i++) await esperar(100);
  if (!salida.includes('Servidor corriendo')) throw new Error('No arrancó:\n' + salida);
  await esperar(500); // la configuración se lee sin bloquear el arranque
  return hijo;
}

const API = 'http://127.0.0.1:4012';
const token = rol => { const ahora = Math.floor((Date.now() + desfase) / 1000); return jwt.sign({ adminId: 'admin', rol, v: 1, iat: ahora, exp: ahora + 3600 }, SECRETO, { algorithm: 'HS256' }); };
let ipN = 0;
async function llamar(metodo, ruta, cuerpo, rol, { csrf = true, ip } = {}) {
  ipN++;
  const headers = { 'content-type': 'application/json', 'cf-connecting-ip': ip || `198.51.${Math.floor(ipN / 250)}.${ipN % 250 + 1}` };
  if (rol) Object.assign(headers, { cookie: `admin_token=${token(rol)}; csrf_token=c` }, csrf ? { 'x-csrf-token': 'c' } : {});
  const res = await fetch(API + ruta, { method: metodo, headers, body: cuerpo ? JSON.stringify(cuerpo) : undefined });
  const texto = await res.text();
  let datos = {}; try { datos = JSON.parse(texto); } catch (e) { /* CSV */ }
  return { status: res.status, datos, texto, headers: res.headers, bytes: texto };
}
const supremo = (metodo, ruta, cuerpo) => llamar(metodo, ruta, cuerpo, 'superadmin');
const responder = (id, envio, respuestas, lugar = 'pagina', extra = {}) => llamar('POST', `/api/encuestas/${id}/respuestas`, { envio, lugar, respuestas }, null, extra);
const uuid = () => crypto.randomUUID();
const guardadas = () => JSON.parse((db.configuracion.find(c => c.clave === 'encuestas') || { valor: '[]' }).valor);

const NUEVA = {
  titulo: '¿Qué te pareció la página?', intro: 'Son 4 preguntas', gracias: '', activa: false, hasta: null, lugares: ['reserva', 'pagina'],
  preguntas: [
    { tipo: 'estrellas', texto: '¿Cuántas estrellas?' },
    { tipo: 'opcion', texto: '¿Fue fácil?', opciones: [{ texto: 'Sí' }, { texto: 'No' }] },
    { tipo: 'varias', texto: '¿Qué usaste?', opciones: [{ texto: 'Calendario' }, { texto: 'Lista de espera' }, { texto: 'Cancelar' }] },
    { tipo: 'texto', texto: '¿Algo más?' }
  ]
};

(async () => {
  await new Promise(ok => mini.servidor.listen(54352, '127.0.0.1', ok));
  ponerHora('2026-11-20T13:00:00Z');
  let hijo = await arrancar();

  // ===== Sin la tabla todavía =====
  let r = await llamar('GET', '/api/configuracion');
  anotar('Sin encuestas, la página recibe encuesta: null', r.status === 200 && r.datos.encuesta === null, JSON.stringify(r.datos.encuesta));
  r = await supremo('GET', '/api/superadmin/encuestas');
  anotar('Sin la tabla: el panel lista igual, con disponible: false', r.status === 200 && r.datos.disponible === false && r.datos.encuestas.length === 0, r.texto);
  r = await supremo('POST', '/api/superadmin/encuestas', { ...NUEVA, activa: true });
  anotar('Sin la tabla no se puede activar (503 con mensaje)', r.status === 503 && /migracion-encuestas/.test(r.datos.error) && guardadas().length === 0, r.texto);
  r = await supremo('POST', '/api/superadmin/encuestas', NUEVA);
  anotar('Sin la tabla se puede preparar inactiva', r.status === 200, r.texto);
  const previa = r.datos.encuesta;
  r = await supremo('GET', `/api/superadmin/encuestas/${previa.id}/resultados`);
  anotar('Sin la tabla, los resultados dan 0', r.status === 200 && r.datos.total === 0, r.texto);
  r = await supremo('GET', '/api/superadmin/copia?formato=json');
  anotar('Sin la tabla, la copia completa sale igual', r.status === 200 && r.datos.tablas.encuesta_respuestas.length === 0 && r.datos.tablas.reservas.length === 1, r.texto.slice(0, 200));
  await hasta(() => db.reservas[0].nombre_solicitante === '(datos eliminados)' && salida.includes('textos viejos de las encuestas'));
  anotar('Sin la tabla, los plazos de conservación se aplican igual (solo un aviso)', db.reservas[0].nombre_solicitante === '(datos eliminados)' &&
    salida.includes('textos viejos de las encuestas') && !salida.includes('"plazos de conservación" falló'), salida.slice(-600));
  r = await supremo('DELETE', `/api/superadmin/encuestas/${previa.id}`, { confirmar: 'ELIMINAR' });
  anotar('Sin la tabla se puede borrar una encuesta', r.status === 200 && guardadas().length === 0, r.texto);

  // ===== Con la tabla (dos respuestas viejas para los plazos) =====
  hijo.kill(); await esperar(300);
  db.encuesta_respuestas = [
    { id: 1, encuesta_id: 'evieja', envio: uuid(), lugar: 'pagina', respuestas: { p1: 4 }, textos: { p2: 'texto viejo' }, creado_en: '2026-05-19T12:00:00+00:00' },
    { id: 2, encuesta_id: 'evieja', envio: uuid(), lugar: 'pagina', respuestas: { p1: 2 }, textos: { p2: 'texto reciente' }, creado_en: '2026-05-21T12:00:00+00:00' }
  ];
  db.configuracion.push({ clave: 'copia_mensual_enviada', valor: '2026-11' });
  hijo = await arrancar();
  await hasta(() => JSON.stringify(db.encuesta_respuestas[0].textos) === '{}');
  anotar('A los 6 meses se vacían los textos y quedan las respuestas', JSON.stringify(db.encuesta_respuestas[0].textos) === '{}' && db.encuesta_respuestas[0].respuestas.p1 === 4 &&
    db.encuesta_respuestas[1].textos.p2 === 'texto reciente', JSON.stringify(db.encuesta_respuestas));
  db.encuesta_respuestas.length = 0;

  // ===== Permisos =====
  const rutas = [['GET', ''], ['POST', ''], ['PUT', '/e1'], ['DELETE', '/e1'], ['GET', '/e1/resultados'], ['GET', '/e1/csv']];
  const sin = [], comun = [], sinCsrf = [];
  for (const [m, resto] of rutas) {
    const cuerpo = m === 'GET' ? undefined : NUEVA;
    sin.push((await llamar(m, '/api/superadmin/encuestas' + resto, cuerpo)).status);
    comun.push((await llamar(m, '/api/superadmin/encuestas' + resto, cuerpo, 'admin')).status);
    if (m !== 'GET') sinCsrf.push((await llamar(m, '/api/superadmin/encuestas' + resto, cuerpo, 'superadmin', { csrf: false })).status);
  }
  anotar('Sin sesión: 401 en todas las rutas', sin.every(s => s === 401), sin.join());
  anotar('Admin común: 403 en todas las rutas', comun.every(s => s === 403), comun.join());
  anotar('Sin CSRF no se cambia nada (403)', sinCsrf.every(s => s === 403) && guardadas().length === 0, sinCsrf.join());

  // ===== Validaciones =====
  const q = NUEVA.preguntas;
  const invalidas = {
    'sin título': { titulo: '  ' }, 'título largo': { titulo: 'x'.repeat(81) }, 'título que no es texto': { titulo: { a: 1 } }, 'intro larga': { intro: 'x'.repeat(301) },
    'gracias largo': { gracias: 'x'.repeat(201) }, 'activa no booleana': { activa: 'si' }, 'fecha mala': { hasta: '2026-02-30' }, 'sin lugares': { lugares: [] },
    'lugar desconocido': { lugares: ['inicio'] }, 'sin preguntas': { preguntas: [] }, '9 preguntas': { preguntas: Array(9).fill(q[0]) }, 'pregunta null': { preguntas: [null] },
    'tipo desconocido': { preguntas: [{ tipo: 'fecha', texto: 'a' }] }, 'pregunta sin texto': { preguntas: [{ tipo: 'texto', texto: '' }] },
    'una sola opción': { preguntas: [{ tipo: 'opcion', texto: 'a', opciones: [{ texto: 'x' }] }] },
    '11 opciones': { preguntas: [{ tipo: 'varias', texto: 'a', opciones: Array.from({ length: 11 }, (_, i) => ({ texto: 'o' + i })) }] },
    'opciones repetidas': { preguntas: [{ tipo: 'opcion', texto: 'a', opciones: [{ texto: 'Sí' }, { texto: ' sí ' }] }] },
    'activa vencida': { activa: true, hasta: '2026-11-19' }
  };
  const malas = [];
  for (const [nombre, cambio] of Object.entries(invalidas)) {
    r = await supremo('POST', '/api/superadmin/encuestas', { ...NUEVA, ...cambio });
    if (r.status !== 400 || !r.datos.error) malas.push(`${nombre}:${r.status}`);
  }
  anotar(`Rechaza con 400 y mensaje ${Object.keys(invalidas).length} casos inválidos`, malas.length === 0 && guardadas().length === 0, malas.join(', '));

  // ===== Crear, ids y una sola activa =====
  r = await supremo('POST', '/api/superadmin/encuestas', { ...NUEVA, activa: true, id: '__proto__' });
  const e1 = r.datos.encuesta || { preguntas: [] };
  anotar('Crear: el servidor pone todos los ids', r.status === 200 && /^e[0-9a-z]+$/.test(e1.id) && e1.preguntas.every(p => /^p[0-9a-z]+$/.test(p.id)) &&
    e1.preguntas[1].opciones.every(o => /^o[0-9a-z]+$/.test(o.id)) && e1.preguntas[0].opciones.length === 0 && e1.creada_en, r.texto);
  anotar('Queda en el registro de actividad', (await hasta(() => db.registro_actividad.some(a => a.accion === 'Creó una encuesta'))) , '');
  r = await llamar('GET', '/api/configuracion');
  anotar('La página recibe la activa, con el agradecimiento por defecto y sin datos internos', r.datos.encuesta && r.datos.encuesta.id === e1.id && r.datos.encuesta.gracias === '¡Gracias por tu opinión!' &&
    r.datos.encuesta.activa === undefined && r.datos.encuesta.creada_en === undefined && r.datos.encuesta.preguntas.length === 4, JSON.stringify(r.datos.encuesta));

  r = await supremo('POST', '/api/superadmin/encuestas', { ...NUEVA, titulo: 'Otra', activa: true });
  const e2 = r.datos.encuesta;
  anotar('Activar una desactiva las demás', guardadas().filter(e => e.activa).map(e => e.id).join() === e2.id, JSON.stringify(guardadas().map(e => e.activa)));
  r = await supremo('PUT', `/api/superadmin/encuestas/${e1.id}`, { ...e1, activa: true });
  anotar('Volver a activar la primera', r.status === 200 && guardadas().filter(e => e.activa).map(e => e.id).join() === e1.id, r.texto);

  // ===== Responder =====
  const [pE, pO, pV, pT] = e1.preguntas;
  const [oSi, oNo] = pO.opciones;
  const [oCal, oEsp, oCan] = pV.opciones;
  const filas = () => db.encuesta_respuestas;
  const envio1 = uuid();
  r = await responder(e1.id, envio1, { [pE.id]: 4 });
  anotar('Envío parcial (un toque): se guarda', r.status === 200 && filas().length === 1 && filas()[0].respuestas[pE.id] === 4, r.texto);
  r = await responder(e1.id, envio1, { [pE.id]: 5, [pO.id]: oSi.id, [pV.id]: [oCan.id, oCal.id, oCal.id, 'oborrada'], [pT.id]: '  =SUMA(A1)\nMuy buena  ', pborrada: 3, ['__proto__']: 1, constructor: 2 });
  const f1 = filas()[0];
  anotar('Completar con el mismo envío no duplica', r.status === 200 && filas().length === 1 && f1.respuestas[pE.id] === 5 && f1.respuestas[pO.id] === oSi.id && f1.textos[pT.id] === '=SUMA(A1)\nMuy buena', JSON.stringify(filas()));
  anotar('Preguntas y opciones que no existen se ignoran (opciones sin repetir y en orden)', JSON.stringify(Object.keys(f1.respuestas)) === JSON.stringify([pE.id, pO.id, pV.id]) &&
    f1.respuestas[pV.id].join() === [oCal.id, oCan.id].join(), JSON.stringify(f1));
  anotar('Es anónima: solo se guardan las columnas previstas', Object.keys(f1).sort().join() === 'creado_en,encuesta_id,envio,id,lugar,respuestas,textos', Object.keys(f1).join());

  const rechazos = [
    [await responder(e1.id, 'no-es-uuid', { [pE.id]: 4 }), 400], [await responder(e1.id, uuid(), { [pE.id]: 6 }), 400], [await responder(e1.id, uuid(), { [pE.id]: '4' }), 400],
    [await responder(e1.id, uuid(), { [pO.id]: [oSi.id, oNo.id] }), 400], [await responder(e1.id, uuid(), { [pT.id]: 7 }), 400], [await responder(e1.id, uuid(), { [pT.id]: '   ' }), 400],
    [await responder(e1.id, uuid(), { otra: 1 }), 400], [await responder(e1.id, uuid(), {}), 400], [await responder(e1.id, uuid(), [1]), 400],
    [await responder(e1.id, uuid(), { [pE.id]: 4 }, 'otro'), 400], [await responder(e2.id, uuid(), { [pE.id]: 4 }), 404], [await responder('eninguna', uuid(), { [pE.id]: 4 }), 404]
  ];
  anotar('Datos inválidos o vacíos: 400; encuesta que no es la activa: 404', rechazos.every(([x, s]) => x.status === s) && filas().length === 1, rechazos.map(([x]) => x.status).join());
  filas().push({ id: 500, encuesta_id: e2.id, envio: uuid(), lugar: 'pagina', respuestas: {}, textos: {}, creado_en: ahoraFalso() });
  r = await responder(e1.id, filas()[1].envio, { [pE.id]: 1 });
  anotar('Un envío de otra encuesta no se pisa (400)', r.status === 400 && filas()[1].encuesta_id === e2.id && JSON.stringify(filas()[1].respuestas) === '{}', r.texto);
  filas().pop();

  const largo = uuid();
  r = await responder(e1.id, largo, { [pT.id]: '😀'.repeat(600) + '\u0000' }, 'reserva');
  anotar('El texto libre se corta a 500 caracteres sin partir emojis', r.status === 200 && filas()[1].textos[pT.id] === '😀'.repeat(500), r.texto);
  db.encuesta_respuestas.pop();

  // ===== Estadísticas y fechas (borde de la medianoche de Paraguay, UTC-3) =====
  const fila = (id, creado_en, lugar, respuestas, textos = {}) => ({ id, encuesta_id: e1.id, envio: uuid(), lugar, respuestas, textos, creado_en });
  db.encuesta_respuestas = [
    fila(1, '2026-11-01T02:59:59+00:00', 'reserva', { [pE.id]: 1, [pO.id]: oNo.id }, { [pT.id]: 'de octubre' }),
    fila(2, '2026-11-01T03:00:00+00:00', 'pagina', { [pE.id]: 4, [pO.id]: oSi.id, [pV.id]: [oCal.id, oEsp.id] }, { [pT.id]: '=HYPERLINK("x")' }),
    fila(3, '2026-11-15T12:00:00+00:00', 'cancelar', { [pE.id]: 5, [pO.id]: 'oborrada', [pV.id]: [oCal.id] }),
    fila(4, '2026-11-18T02:30:00+00:00', 'pagina', { [pE.id]: 4 }, { [pT.id]: 'Lindo; "todo"' })
  ];
  r = await supremo('GET', `/api/superadmin/encuestas/${e1.id}/resultados`);
  const d = r.datos;
  const [rE, rO, rV, rT] = d.preguntas || [{}, {}, {}, {}];
  anotar('Totales, por lugar y por mes (en hora de Paraguay)', d.total === 4 && JSON.stringify(d.por_lugar) === '{"reserva":1,"cancelar":1,"pagina":2}' &&
    JSON.stringify(d.por_mes) === '[{"mes":"2026-10","cantidad":1},{"mes":"2026-11","cantidad":3}]' && r.headers.get('cache-control') === 'no-store', r.texto);
  anotar('Estrellas: respondieron, promedio y distribución', rE.respondieron === 4 && rE.promedio === 3.5 && rE.distribucion.join() === '1,0,0,2,1', JSON.stringify(rE));
  anotar('Opciones: cantidades en el orden de la encuesta', rO.respondieron === 2 && rO.opciones.map(o => o.cantidad).join() === '1,1' && rV.respondieron === 2 && rV.opciones.map(o => o.cantidad).join() === '2,1,0', JSON.stringify([rO, rV]));
  anotar('Comentarios: los más nuevos primero', rT.respondieron === 3 && rT.comentarios.map(c => c.texto).join('|') === 'Lindo; "todo"|=HYPERLINK("x")|de octubre', JSON.stringify(rT));
  const periodo = async q2 => (await supremo('GET', `/api/superadmin/encuestas/${e1.id}/resultados?${q2}`)).datos;
  const [desde1, hasta31, dia17] = [await periodo('desde=2026-11-01'), await periodo('hasta=2026-10-31'), await periodo('desde=2026-11-17&hasta=2026-11-17')];
  anotar('Desde y hasta son días de Paraguay, inclusive', desde1.total === 3 && hasta31.total === 1 && dia17.total === 1 && dia17.preguntas[0].promedio === 4, `${desde1.total} ${hasta31.total} ${dia17.total}`);
  const vacio = await periodo('desde=2027-01-01');
  anotar('Sin respuestas: promedio null', vacio.total === 0 && vacio.preguntas[0].promedio === null, JSON.stringify(vacio));
  const fechasMalas = [(await supremo('GET', `/api/superadmin/encuestas/${e1.id}/resultados?desde=ayer`)).status, (await supremo('GET', `/api/superadmin/encuestas/${e1.id}/csv?desde=2026-11-02&hasta=2026-11-01`)).status];
  anotar('Período inválido: 400', fechasMalas.join() === '400,400', fechasMalas.join());

  const csv = await fetch(`${API}/api/superadmin/encuestas/${e1.id}/csv?desde=2026-11-01`, { headers: { cookie: `admin_token=${token('superadmin')}` } });
  const bytes = Buffer.from(await csv.arrayBuffer());
  const lineas = bytes.toString('utf8').slice(1).trim().split('\r\n');
  anotar('CSV: con BOM, ";" y una columna por pregunta', bytes.subarray(0, 3).toString('hex') === 'efbbbf' && lineas.length === 4 &&
    lineas[0] === '"Fecha";"Dónde";"¿Cuántas estrellas?";"¿Fue fácil?";"¿Qué usaste?";"¿Algo más?"' && /text\/csv/.test(csv.headers.get('content-type')), lineas.join('\n'));
  anotar('CSV: textos legibles y fórmulas neutralizadas', lineas[1] === `"01/11/2026 00:00";"Página de reservas";"4";"Sí";"Calendario, Lista de espera";"'=HYPERLINK(""x"")"`, lineas[1]);

  r = await supremo('GET', '/api/superadmin/encuestas');
  const enLista = r.datos.encuestas.find(e => e.id === e1.id);
  anotar('La lista trae el total y la última respuesta', r.datos.disponible === true && enLista.total_respuestas === 4 && Date.parse(enLista.ultima_respuesta) === Date.parse('2026-11-18T02:30:00Z'), JSON.stringify(enLista));

  // ===== Editar: los ids se conservan =====
  r = await supremo('PUT', `/api/superadmin/encuestas/${e1.id}`, { ...e1, activa: true, preguntas: [
    { ...pE, texto: 'Estrellas (corregido)' },
    { ...pO, opciones: [{ ...oSi, texto: 'Sí, mucho' }, oNo, { id: 'oinventada', texto: 'Más o menos' }, { id: oNo.id, texto: 'Repetida' }] },
    { ...pV, tipo: 'opcion' },
    pT,
    { id: pT.id, tipo: 'texto', texto: 'Copia' }
  ] });
  const ed = r.datos.encuesta || { preguntas: [] };
  const [nE, nO, nV, nT, nC] = ed.preguntas;
  anotar('Corregir un texto conserva los ids', r.status === 200 && nE.id === pE.id && nO.id === pO.id && nO.opciones[0].id === oSi.id && nO.opciones[1].id === oNo.id && nT.id === pT.id && ed.creada_en === e1.creada_en, r.texto);
  anotar('Id desconocido o repetido, o cambio de tipo: id nuevo', nO && nO.opciones[2].id !== 'oinventada' && nO.opciones[3].id !== oNo.id && nV.id !== pV.id && nC.id !== pT.id, r.texto);
  r = await supremo('GET', `/api/superadmin/encuestas/${e1.id}/resultados`);
  anotar('Las respuestas siguen contando después de corregir', r.datos.preguntas[0].respondieron === 4 && r.datos.preguntas[1].opciones[0].cantidad === 1 && r.datos.preguntas[2].respondieron === 0, r.texto);
  r = await supremo('PUT', '/api/superadmin/encuestas/enoexiste', NUEVA);
  anotar('Guardar una que no existe: 404', r.status === 404, String(r.status));

  // ===== Vencimiento =====
  await supremo('PUT', `/api/superadmin/encuestas/${e1.id}`, { ...ed, activa: true, hasta: '2026-11-20' });
  r = await llamar('GET', '/api/configuracion');
  const elDia = !!r.datos.encuesta;
  ponerHora('2026-11-21T03:00:30Z'); // 21/11, 00:00 en Paraguay
  await esperar(50); // el reloj falso relee su archivo cada 30 ms
  r = await llamar('GET', '/api/configuracion');
  const despues = await responder(e1.id, uuid(), { [pE.id]: 3 });
  anotar('Se muestra hasta el día "hasta" inclusive; vencida no se muestra ni recibe (404)', elDia && r.datos.encuesta === null && despues.status === 404, `${elDia} ${despues.status}`);
  await supremo('PUT', `/api/superadmin/encuestas/${e1.id}`, { ...ed, activa: true, hasta: null });

  // ===== Topes =====
  const misma = uuid();
  const estados = [];
  for (let i = 0; i < 1201; i++) estados.push((await responder(e1.id, misma, { [pE.id]: 3 }, 'pagina', { ip: '203.0.113.9' })).status);
  anotar('Límite por IP: 1200 por hora', estados.slice(0, 1200).every(s => s === 200) && estados[1200] === 429, `${estados.filter(s => s === 200).length} / ${estados[1200]}`);
  db.encuesta_respuestas = Array.from({ length: 1500 }, (_, i) => fila(i + 1, ahoraFalso(), 'pagina', { [pE.id]: 3 }));
  r = await responder(e1.id, uuid(), { [pE.id]: 3 });
  const completa = await responder(e1.id, db.encuesta_respuestas[0].envio, { [pE.id]: 5 });
  anotar('Tope de 1500 respuestas nuevas por día (429); completar una sí se puede', r.status === 429 && completa.status === 200 && db.encuesta_respuestas.length === 1500, `${r.status} ${completa.status}`);

  // ===== Borrado =====
  db.encuesta_respuestas = [fila(1, ahoraFalso(), 'pagina', { [pE.id]: 3 }), { ...fila(2, ahoraFalso(), 'pagina', {}), encuesta_id: e2.id }];
  r = await supremo('DELETE', `/api/superadmin/encuestas/${e1.id}`, {});
  anotar('Borrar sin confirmar: 400', r.status === 400 && db.encuesta_respuestas.length === 2, String(r.status));
  fallarBorrado = true;
  r = await supremo('DELETE', `/api/superadmin/encuestas/${e1.id}`, { confirmar: 'ELIMINAR' });
  fallarBorrado = false;
  anotar('Si fallan las respuestas, la encuesta no se borra', r.status === 500 && guardadas().some(e => e.id === e1.id) && db.encuesta_respuestas.length === 2, r.texto);
  r = await supremo('DELETE', `/api/superadmin/encuestas/${e1.id}`, { confirmar: 'ELIMINAR' });
  anotar('Borrar: se van la encuesta y sus respuestas, no las otras', r.status === 200 && !guardadas().some(e => e.id === e1.id) && db.encuesta_respuestas.length === 1 && db.encuesta_respuestas[0].encuesta_id === e2.id, r.texto);

  // ===== Tope de encuestas, cuerpo grande y datos rotos en la base =====
  const grande = { ...NUEVA, preguntas: Array.from({ length: 8 }, (_, i) => ({ tipo: 'varias', texto: 'p'.repeat(200), opciones: Array.from({ length: 10 }, (_, j) => ({ texto: `${i}-${j}-`.padEnd(80, 'ñ') })) })) };
  r = await supremo('POST', '/api/superadmin/encuestas', grande);
  anotar('Una encuesta grande (más de 10 KB) se guarda', Buffer.byteLength(JSON.stringify(grande)) > 10240 && r.status === 200, String(r.status));
  for (let i = guardadas().length; i < 12; i++) await supremo('POST', '/api/superadmin/encuestas', NUEVA);
  r = await supremo('POST', '/api/superadmin/encuestas', NUEVA);
  anotar('Hasta 12 encuestas', r.status === 400 && guardadas().length === 12, `${r.status} ${guardadas().length}`);
  const config = db.configuracion.find(c => c.clave === 'encuestas');
  config.valor = JSON.stringify([null, { id: 'emala', titulo: 'sin preguntas' }, { ...e2, activa: true }]);
  hijo.kill(); await esperar(300);
  hijo = await arrancar();
  r = await llamar('GET', '/api/configuracion');
  const lista = await supremo('GET', '/api/superadmin/encuestas');
  anotar('Una encuesta inválida en la base se ignora sin tumbar nada', r.status === 200 && r.datos.encuesta && r.datos.encuesta.id === e2.id && lista.datos.encuestas.length === 1, r.texto.slice(0, 200));
  config.valor = '{roto';
  hijo.kill(); await esperar(300);
  hijo = await arrancar();
  r = await llamar('GET', '/api/configuracion');
  anotar('Un JSON roto en la base deja la página sin encuesta', r.status === 200 && r.datos.encuesta === null && r.datos.turnos_frente.length === 3, r.texto.slice(0, 200));

  hijo.kill();
  mini.servidor.close();
  const ok = resultados.filter(x => x.ok).length;
  resultados.forEach(x => console.log(`${x.ok ? 'OK  ' : 'FALLA'} ${x.nombre}${x.ok ? '' : '  ->  ' + x.detalle}`));
  console.log(`\n${ok}/${resultados.length} pruebas correctas`);
  process.exit(ok === resultados.length ? 0 : 1);
})().catch(e => { console.error(e); console.error(salida.slice(-2000)); process.exit(1); });
