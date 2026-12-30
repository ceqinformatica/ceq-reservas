// Cambios de una sola vez en los textos legales guardados (encuestas, dirección del sitio y
// tipografías). Los usa aplicarCambioLegalEncuestas() en server.js; una vez aplicados en
// producción, este archivo, esa función y su prueba se pueden borrar.
// Son funciones puras: devuelven un contenido nuevo y lanzan un Error si un ancla no está
// exactamente una vez.
const DIRECCION_VIEJA = 'reservas.ceq-una.com';
const DIRECCION_NUEVA = 'ceq-una.com/reservas';

const LINEA_PRIVACIDAD_3G = 'g) **Encuestas de opinión:** las respuestas a encuestas breves y voluntarias sobre el Sistema, con su fecha y la parte de la página en la que se respondieron. Se guardan de forma anónima: no se registran junto a ellas el nombre, el correo electrónico, el celular, la dirección IP ni el número de Reserva. El Usuario debe abstenerse de escribir datos personales en los comentarios.';
const LINEA_PRIVACIDAD_4G = 'g) Conocer la opinión de los Usuarios sobre el Sistema, mediante encuestas anónimas, para mejorarlo y elaborar estadísticas.';
const GOOGLE_VIEJO = 'Google (planilla interna, copias de seguridad y tipografías del sitio)';
const GOOGLE_NUEVO = 'Google (planilla interna y copias de seguridad)';
const LINEA_PRIVACIDAD_10F = 'f) **Encuestas de opinión:** los comentarios escritos se suprimen de forma automática a los seis (6) meses. Las calificaciones y las opciones elegidas, que no permiten identificar a las personas, se conservan con fines estadísticos.';
const FRASE_PRIVACIDAD_13_1 = 'También guardan en el navegador la indicación de que el Usuario ya respondió o cerró una encuesta, para no volver a mostrársela.';

function exigirUna(cantidad, ancla, donde) {
  if (cantidad !== 1) throw new Error(`${donde}: "${ancla}" tiene que estar exactamente una vez (está ${cantidad})`);
}

function reemplazar(texto, viejo, nuevo, donde) {
  const partes = String(texto).split(viejo);
  exigirUna(partes.length - 1, viejo, donde);
  return partes.join(nuevo);
}

function copiar(doc) {
  return structuredClone({ intro: doc.intro, articulos: doc.articulos, plantillas: doc.plantillas });
}

// Cambia el texto del artículo cuyo título empieza con "Artículo N."
function cambiarArticulo(doc, n, cambio) {
  const prefijo = `Artículo ${n}.`;
  const encontrados = doc.articulos.filter(a => a.titulo.startsWith(prefijo));
  exigirUna(encontrados.length, prefijo, 'Los títulos');
  encontrados[0].texto = cambio(encontrados[0].texto, prefijo);
}

// Agrega una línea con letra justo debajo de la que empieza con la letra anterior
function insertarDebajo(texto, letraAnterior, lineaNueva, donde) {
  const lineas = texto.split('\n');
  const letraNueva = lineaNueva.slice(0, 3);
  if (lineas.some(l => l.trim().startsWith(letraNueva))) throw new Error(`${donde}: ya existe el punto "${letraNueva.trim()}"`);
  const posiciones = lineas.flatMap((l, i) => (l.trim().startsWith(letraAnterior) ? [i] : []));
  exigirUna(posiciones.length, letraAnterior, donde);
  lineas.splice(posiciones[0] + 1, 0, lineaNueva);
  return lineas.join('\n');
}

function cambiarPrivacidad(original) {
  const doc = copiar(original);
  doc.intro = reemplazar(doc.intro, DIRECCION_VIEJA, DIRECCION_NUEVA, 'La introducción');
  cambiarArticulo(doc, 3, (t, donde) => insertarDebajo(t, 'f) ', LINEA_PRIVACIDAD_3G, donde));
  cambiarArticulo(doc, 4, (t, donde) => insertarDebajo(t, 'f) ', LINEA_PRIVACIDAD_4G, donde));
  cambiarArticulo(doc, 9, (t, donde) => reemplazar(t, GOOGLE_VIEJO, GOOGLE_NUEVO, donde));
  cambiarArticulo(doc, 10, (t, donde) => insertarDebajo(t, 'e) ', LINEA_PRIVACIDAD_10F, donde));
  cambiarArticulo(doc, 13, (t, donde) => {
    const parrafos = reemplazar(t, 'Únicamente guardan', 'Guardan', donde).split(/\n\s*\n/);
    const posicion = punto => {
      const posiciones = parrafos.flatMap((p, i) => (p.trim().startsWith(punto) ? [i] : []));
      exigirUna(posiciones.length, punto, donde);
      return posiciones[0];
    };
    parrafos[posicion('13.1.')] += ` ${FRASE_PRIVACIDAD_13_1}`;
    parrafos.splice(posicion('13.3.'), 1);
    return parrafos.join('\n\n');
  });
  return doc;
}

function cambiarTerminos(original) {
  const doc = copiar(original);
  doc.intro = reemplazar(doc.intro, DIRECCION_VIEJA, DIRECCION_NUEVA, 'La introducción');
  cambiarArticulo(doc, 1, (t, donde) => reemplazar(t, DIRECCION_VIEJA, DIRECCION_NUEVA, donde));
  return doc;
}

module.exports = { cambiarPrivacidad, cambiarTerminos };
