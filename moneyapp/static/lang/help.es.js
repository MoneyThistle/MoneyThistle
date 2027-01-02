// Ayuda de MoneyThistle en español (Latinoamérica). Traducida por IA; aún sin revisar por un hablante nativo.
"use strict";
I18N.helpText({
  guides: {
    about: { title: "Acerca de MoneyThistle", body: `
      <p><b>Por qué existe.</b> Durante años, Microsoft Money Plus Sunset fue lo último de algo bueno: un programa de finanzas
      gratuito y sin conexión que guardaba todo en tu propia computadora. Microsoft dejó de hacer Money hace mucho, y la edición
      Sunset solo envejece. MoneyThistle nació del deseo de una familia de conservar esa forma de hacer las cosas, pero más simple:
      las mismas cuentas, registros, facturas, presupuesto e informes, funcionando en casa (en una computadora, un servidor
      doméstico o en Docker), abierto en cualquier navegador de las computadoras y teléfonos de la familia, sin conexión con bancos y
      con respaldos automáticos en Nextcloud o lugares parecidos. Está pensado para que cualquiera en la familia lo pueda usar, no
      solo quien lo instaló.</p>
      <p>Se construyó después de estudiar cómo se comporta Money Plus Sunset (sus categorías, tipos de cuenta, calendarios de
      facturas y reglas de respaldo) y luego se escribió desde cero; no contiene nada de código de Microsoft.</p>
      <p><b>Cómo se hizo: "vibe coding".</b> Para ser claros desde el principio: MoneyThistle lo escribió una IA. Casi todo su
      código, sus pantallas, esta Ayuda y sus pruebas automáticas los produjo Claude, de Anthropic, a partir de pedidos en lenguaje
      sencillo. Su responsable humano decidió qué debía hacer y cómo debía sentirse, usó y probó cada función, reportó lo que
      fallaba y volvió a pedir hasta que funcionó. El responsable no ha revisado el código línea por línea.</p>
      <p><b>Qué significa para ti.</b> MoneyThistle tiene un conjunto de pruebas automáticas y uso real diario, pero no ha tenido
      revisión profesional de código ni auditoría de seguridad. Así que:</p>
      <ul>
        <li>Ten respaldos (MoneyThistle los hace solo; revisa de vez en cuando que se verifiquen).</li>
        <li>Mantenlo en tu red de casa o en Tailscale, nunca abierto al internet público.</li>
        <li>Compara los números importantes con los estados de cuenta del banco y de la tarjeta, como con cualquier programa de finanzas.</li>
        <li>Si sabes leer código: revisiones, reportes de errores y correcciones son muy bienvenidos.</li>
      </ul>
      <p><b>Software libre.</b> MoneyThistle es libre y de código abierto bajo la GNU AGPL-3.0, y viene sin ninguna garantía.
      Puedes usarlo, cambiarlo y compartirlo; una versión modificada que ofrezcas a otros, también como sitio web, debe compartir
      sus cambios. El enlace al pie de cada página descarga el código fuente exactamente de esta copia. No toma ningún dato tuyo
      ni envía nada a ningún lado, salvo a donde tú le indiques (tus respaldos y notificaciones).</p>` },
    start: { title: "Primeros pasos", body: `
      <p>MoneyThistle guarda el dinero de tu hogar en un solo lugar: cuentas y sus registros, facturas y depósitos en un calendario,
      un presupuesto mensual, informes y respaldos automáticos. No hay conexión con el banco: tú escribes los movimientos, o los
      traes de un archivo que tu banco te deja descargar.</p>
      <ol>
        <li><b>Agrega tus cuentas</b> (Cuentas → Nuevo): corriente, ahorros, tarjetas de crédito, préstamos, inversiones.
          Ingresa el saldo de cada una a una fecha y, para tarjetas y préstamos, lo que debes.</li>
        <li><b>Pon las facturas y pagos de nómina regulares en el calendario</b> (Facturas y depósitos) para que el Inicio muestre
          lo que viene y el presupuesto sepa qué esperar.</li>
        <li><b>Registra lo que pasa</b> en el registro de cada cuenta, o con <a href="#/help/quick">Agregar rápido</a>
          en tu teléfono.</li>
        <li><b>Activa los respaldos</b> (Respaldos): una carpeta y, de preferencia, también Nextcloud u otro servidor WebDAV.</li>
      </ol>
      <p>Personaliza el Inicio con <b>Personalizar</b> en la página de Inicio. Repite el recorrido cuando quieras desde esta página de Ayuda.</p>
      <p><b>Idioma:</b> la primera tarjeta del recorrido muestra el idioma, ya el que pide tu navegador; elige otro y el recorrido (y MoneyThistle) cambian a ese. Configuración → Apariencia lo cambia cuando quieras.</p>` },
    register: { title: "Las cuentas y el registro", body: `
      <p>Cada cuenta tiene un <b>registro</b>: cada movimiento con su fecha, beneficiario, categoría, monto y el saldo acumulado.
      Escribe uno nuevo en la línea de abajo: elige <b>Retiro</b> o <b>Depósito</b> y llena el beneficiario; MoneyThistle recuerda
      la categoría y el monto habituales de cada beneficiario.</p>
      <ul>
        <li><b>Nombres:</b> dos cuentas de un mismo entorno no pueden llamarse igual (sin contar mayúsculas ni espacios), cuentas cerradas incluidas; el nombre de una cuenta eliminada vuelve a quedar libre. Para dos tarjetas o cuentas del mismo banco, añade los 4 últimos dígitos: <i>Cuenta corriente Banco - 1234</i>.</li>
        <li><b>Cambiar un movimiento:</b> haz clic en él en el registro. Aparece en la línea de abajo, bloqueado; elige
          <b>Editar movimiento</b>, cámbialo y luego <b>Guardar cambios</b> (o <b>Cancelar</b>). El bote de basura lo elimina.</li>
        <li><b>Recibos de nómina y pagos divididos</b> se ven en una línea; <i>▸ partes</i> muestra cada parte (impuestos,
          deducciones, capital e intereses), y hacer clic en la línea lo abre. Cierra cualquier ventana con ✕, Esc o un clic
          al lado: si algo cambió, pregunta si guardar antes.</li>
        <li><b>Transferencias:</b> elige <b>Transferencia</b> en la línea bajo el registro y luego la cuenta de la que sale el dinero y
          la cuenta a la que va. Una de las dos es siempre la cuenta en la que estás. El movimiento correspondiente se agrega solo a la
          otra cuenta. Entre dos monedas, escribe también el monto que llega. Las cuentas que se ofrecen son las de la vista elegida arriba.</li>
        <li><b>Un movimiento sin terminar</b> sigue abierto cuando cambias la vista de arriba, mientras la vista tenga su cuenta. Una cuenta
          elegida que no está en la vista nueva se quita, y el formulario lo dice. Ir a otro lugar pregunta primero y luego lo borra.</li>
        <li><b>Movimientos divididos</b> (un pago de préstamo, un recibo de nómina) aparecen como una línea con sus partes abajo.</li>
        <li><b>Monto y colores:</b> una sola columna Monto: <b>+</b> es dinero que entra a esta cuenta, <b>-</b> dinero
          que sale (una transferencia es + en la cuenta a la que llega y - en la que deja). El signo y las barras a ambos
          lados de cada línea usan los colores que Facturas y depósitos usa para el dinero que entra y que sale. Uno de
          cada dos movimientos va un poco sombreado, para seguir una línea de punta a punta.</li>
        <li><b>Con fecha posterior a hoy:</b> los movimientos de días por venir tienen barras amarillas a ambos lados y un
          fondo sombreado, para distinguir bien el pasado del futuro.</li>
        <li><b>Varios movimientos a la vez:</b> mantén presionado un movimiento (o el botón del mouse sobre él) para empezar
          a seleccionar: aparecen casillas a la izquierda. Haz clic o toca movimientos para agregarlos o quitarlos,
          Mayús+clic para tomar todo desde el primero (en un teléfono, mantén presionado un segundo movimiento), o marca la
          casilla de arriba para todos. La línea de abajo los cambia a todos: Categoría, Núm., Nota y Estado (Compensado o
          Conciliado). El monto, la fecha y el beneficiario se cambian de a uno, y nada se elimina en bloque. Antes de
          aplicar dice cuántos cambian, cuáles quedan fuera y por qué (los compensados o conciliados están bloqueados;
          transferencias, pagos divididos y nóminas conservan su categoría; una categoría va solo a movimientos de su
          tipo), y su total. <b>Borrar la selección</b>, Esc, otra página o un filtro la terminan.</li>
        <li><b>Clic derecho en un movimiento</b> (en una computadora) para un menú: Editar, Marcar como compensado,
          conciliado o no compensado, Filtrar por este beneficiario o categoría, Seleccionar, Duplicar (una copia con fecha
          de hoy; para un pago dividido o recibo de nómina, su formulario completado desde ese), Hacer recurrente (la ficha de Facturas y depósitos, completada desde el movimiento, su próxima fecha un
          período después), Mover a otra cuenta (no para transferencias, ni para un movimiento compensado o conciliado; uno
          que vino de un elemento programado sigue registrado) y Eliminar. Una transferencia también ofrece Ir a la otra
          cuenta; un movimiento de un elemento programado, Abrir en Facturas y depósitos. Con varios seleccionados, el clic
          derecho en uno de ellos muestra lo que se aplica a todos. Todo lo del menú también se hace sin él.</li>
        <li><b>Deshacer:</b> el botón de arriba deshace la última acción de esta página (hasta cinco, la más reciente
          primero), después de preguntar: una edición, una eliminación, un cambio de cuenta, un cambio de varios
          movimientos, un elemento programado creado. Deja el puntero encima para ver los demás. Una eliminación deshecha vuelve completa (sigue registrada
          para su elemento programado, un recibo de nómina sigue siéndolo). Si algo que desharía cambió
          desde entonces, o ahora está compensado o conciliado, espera y dice por qué. Deshacer dura hasta cerrar sesión o
          cambiar de entorno; para algo más antiguo están los respaldos.</li>
        <li><b>Al volver:</b> mientras el navegador siga abierto, Cuentas, Informes, Facturas y depósitos y Configuración
          se abren donde los dejaste (la última cuenta, informe o sección). Una sesión nueva del navegador empieza desde la
          primera página de cada uno.</li>
        <li><b>Orden:</b> "Más recientes primero" cambia el orden. Los movimientos del mismo día pueden cambiar de orden: abre el 🔒 al principio de la columna de asas (a la izquierda de C) y arrastra un movimiento por su asa (en el teléfono, ▲ ▼).</li>
        <li><b>Filtros:</b> el pequeño embudo en el encabezado de una columna abre un panel pequeño justo debajo. Beneficiario,
          Categoría y Nota muestran sus valores de los últimos 90 días: marca los que quieres ver (cualquiera de ellos). Escribir
          en <b>Buscar</b> busca en todos los valores de la cuenta y solo acota la lista; <b>Enter</b> marca todo lo que se
          muestra y cierra el panel (en Fecha y Monto también, Enter aplica y cierra), y los valores marcados quedan arriba. Estado marca Compensado, Conciliado o No compensado. Fecha toma una sola
          opción: Cualquier fecha, Últimos 7 días, Últimos 30 días, Este mes, El mes pasado, un mes, o Desde y Hasta (un solo
          día: el mismo día en los dos). Monto toma Igual a o Desde y Hasta, en cualquier sentido, con Entrada o Salida para un
          solo sentido. En Fecha y Monto, la última opción que tocas es el filtro. Las columnas y la búsqueda se aplican juntas.
          Mientras algo filtra la lista, aparece un embudo con una pequeña x a la izquierda de la búsqueda: lo borra todo de una
          vez (también Esc en la búsqueda). En un teléfono, usa <b>Filtros</b> ahí.</li>
        <li><b>Conciliado y verificado:</b> haz clic en la columna de estado para marcar un movimiento como conciliado (C) o
          verificado (R). <b>Conciliar la cuenta</b> te guía para cuadrar un estado de cuenta.
          Un movimiento compensado o conciliado queda bloqueado: solo puede cambiar su estado (entre C y R). Para cambiar
          lo demás, o eliminarlo, márcalo primero como no compensado (uno a la vez, tras una confirmación).</li>
        <li><b>Detalles de la cuenta</b> guardan el banco, el número de cuenta, el sitio web, el teléfono y la tasa de interés y,
          para tarjetas, el límite y los días del estado de cuenta.</li>
        <li><b>Favoritas y orden:</b> haz clic en la ☆ junto a una cuenta de la lista para hacerla favorita (★); las favoritas van primero en su grupo.
          Para cambiar el orden, abre el 🔒 arriba de la lista (el mismo candado sirve donde sea que se pueda cambiar el orden), arrastra una cuenta (en el teléfono, ▲ ▼) y vuelve a cerrarlo; salir de Cuentas también lo cierra.
          Favoritas y orden son solo tuyos: cada persona que usa las mismas cuentas mantiene los suyos.</li>
        <li><b>Un pago de nómina con su recibo:</b> un clic lo muestra en la línea de abajo como cualquier movimiento, con <b>Recibos</b> (guarda ahí el PDF del recibo de nómina)
          y <b>Recibo de nómina</b>, que lo abre. La etiqueta verde <b>Recibo de nómina</b> en la línea lo abre directamente.</li>
              <li><b>Nuevo:</b> un solo botón para cualquier cuenta nueva: elige una cuenta bancaria, una tarjeta de crédito, un préstamo, una cuenta de inversión o jubilación, o una propiedad.</li>
        <li><b>Cambiar el orden es un modo:</b> mientras un 🔒 está abierto, los elementos no responden (no se abre ningún movimiento, las estrellas y la marca C/R no cambian); solo las asas (▲ ▼ en el teléfono) mueven. Ciérralo de nuevo, pulsa Esc o sal de la página para terminar.</li>
        <li><b>Un pago dividido</b> (capital e intereses de un préstamo, una división) se muestra en la línea de abajo como cualquier movimiento; <b>Abrir el pago</b> muestra sus partes y su fecha.</li>
        <li><b>Dividir el movimiento</b> (en la línea de abajo de un movimiento), o un clic en <b>Split</b> de un pago dividido en
          el registro, abre el editor de división. Divide después una factura, un depósito o un estado de tarjeta por categoría, o
          cambia las partes de una división: agregar, quitar, cambiar una categoría o un monto. El total queda igual (cámbialo
          editando el movimiento); lo que no ubicas queda en la primera línea, o, en una división escrita parte por parte, la
          diferencia debe ser cero. <b>Quitar la división</b> lo vuelve un solo movimiento. Un depósito simple puede recibir un
          <b>recibo de nómina</b> igual (elige Nómina): desde entonces es una nómina, y <b>Quitar el recibo de nómina</b> en el
          recibo lo vuelve un depósito simple. Antes de guardar puedes cambiar entre los dos; después, el tipo queda. Editar un
          movimiento de un elemento programado no cambia el elemento. No para movimientos compensados o conciliados,
          transferencias ni pagos de préstamo (sus partes son capital e intereses).</li>
      </ul>` },
    balances: { title: "Saldo y saldo compensado", body: `
      <p>Una cuenta tiene tres montos.</p>
      <ul>
        <li><b>Saldo compensado</b>: los movimientos marcados como compensados (C) o conciliados (R), con fecha de hoy o antes: lo que el banco ya contó. Es el que se compara con el saldo del banco. Aparece en el registro y en la página Cuentas.</li>
        <li><b>Saldo actual</b>: todo lo que tiene fecha de hoy o antes, compensado o no. Toda lista de cuentas lo muestra (el Inicio, la página Cuentas, la lista junto a cada registro), y el patrimonio neto y Lo que viene parten de él. Por eso el Inicio dice <i>Al día de hoy</i>.</li>
        <li><b>Saldo del registro</b>: cada movimiento del registro, incluso los fechados después de hoy (una factura anotada por adelantado, por ejemplo). Aparece arriba del registro (como <i>Saldo</i>) y en la página Cuentas.</li>
        <li><b>Por qué difieren:</b> cheques aún no cobrados, cargos de tarjeta pendientes y depósitos aún no acreditados cuentan en el saldo actual, pero no en el compensado; los movimientos fechados después de hoy cuentan solo en el saldo del registro.</li>
        <li><b>Cuándo revisar:</b> una diferencia que va y viene es normal. Una que no deja de crecer, o movimientos de hace semanas aún sin compensar, suele indicar algo que nunca llegó al banco o que se anotó dos veces.
          <b>Conciliar la cuenta</b> recorre un estado de cuenta y marca lo que coincide. Una cuenta nunca conciliada muestra una gran diferencia solo porque aún no hay nada marcado.</li>
      </ul>
      <p><b>Puntos de control del saldo</b> (cuentas corrientes, de ahorro y de efectivo): un punto de control del saldo anota
      el saldo que muestra su banco. Elija <b>Punto de control del saldo</b> en la línea bajo el registro y escriba la fecha
      (hoy o antes, nunca antes de la apertura de la cuenta) y el saldo, con signo menos si la cuenta está en descubierto.
      La nota es opcional y se puede cambiar en cualquier momento.</p>
      <ul>
        <li><b>De ahí en adelante, el saldo parte de él.</b> Cada saldo (el del registro, el compensado, el actual, el Inicio, Cuentas, Informes, Lo que viene) suma solo lo que viene después de él. Los movimientos anteriores siguen en el registro y siguen contando en los informes; solo que no llegan al saldo posterior. Agregar, cambiar o eliminar un movimiento anterior cambia el saldo justo antes de él, nunca su cifra ni nada posterior.</li>
        <li><b>No es dinero que entra ni que sale.</b> No tiene importe ni categoría: ningún informe, presupuesto ni promedio de un elemento programado lo cuenta, y nunca se calcula ni se muestra una diferencia a partir de él.</li>
        <li><b>Su lugar:</b> con fecha de hoy va después de los movimientos de ese día hasta ahora, y los que se agreguen ese día más tarde van después de él; con fecha anterior va al final de su día. Solo se mueve hacia arriba o hacia abajo dentro de su propio día (abra el 🔒 sobre el registro), nunca a otra fecha.</li>
        <li><b>Siempre compensado, nunca bloqueado:</b> cuenta igual en el saldo compensado y en el actual, no marca como compensado ningún otro movimiento, y su fecha, saldo y nota se pueden seguir cambiando. Al eliminarlo, primero se muestra cuál sería el saldo sin él.</li>
        <li><b>Un movimiento que el banco cuenta después:</b> un cheque emitido antes de un punto de control pero cobrado después no es problema. El saldo del banco ese día no lo incluía, y sigue antes del punto de control, así que el saldo posterior no lo cuenta hasta que un punto de control posterior (anotado cuando el banco ya lo tiene) lo haga. Nada le avisa ni lo marca como compensado.</li>
        <li><b>Conciliar la cuenta</b> parte del último punto de control con fecha del estado de cuenta o anterior: los movimientos hasta él no forman parte de ese estado de cuenta, y un punto de control nunca se marca.</li>
        <li><b>Exportar:</b> la exportación CSV de MoneyThistle marca cada punto de control (su fecha, su lugar en el día, su saldo y su nota), y al traer ese archivo a MoneyThistle se vuelven a crear. Otros programas no tienen puntos de control del saldo: un archivo abierto en otro programa los pierde.</li>
      </ul>` },
    cards: { title: "Tarjetas de crédito", body: `
      <p>Cada tarjeta se lleva de una de dos formas (Detalles de la cuenta → <i>¿Cómo llevas esta tarjeta?</i>):</p>
      <ul>
        <li><b>Saldo del estado de cuenta:</b> una vez al mes ingresas el saldo del estado de cuenta; un movimiento deja la tarjeta
          en lo que debe. Con el día de corte lleno, el Inicio te recuerda cuando un estado de cuenta ha cerrado.
          Un estado de cuenta dice lo que la tarjeta debía ese día; no es un cargo. Uno con fecha anterior al saldo inicial
          de la tarjeta se guarda como el último estado y no cambia nada (el saldo inicial ya cubre ese día).
          <b>Dividir por categoría</b> en la ficha del estado detalla los gastos del mes: todo el monto empieza en la
          categoría de la tarjeta (<i>¿Para qué se usa esta tarjeta?</i>, o ninguna categoría); cada categoría que agregas
          (supermercado, viajes, los intereses...) saca su monto de ella, y el resto queda ahí. Las partes siempre suman el
          movimiento del estado. Un mes en que pagos y reembolsos superan los gastos no se divide, y un estado registrado de
          nuevo para su fecha vuelve con su división para revisar.</li>
        <li><b>Cada compra:</b> registras cada cargo. El presupuesto por elementos programados muestra los cargos del mes como
          pendientes, que se pagan después con el pago de la tarjeta, para que nada cuente dos veces.</li>
      </ul>
      <p><b>Pagar una tarjeta:</b> una transferencia de la cuenta corriente a la tarjeta. Un botón ofrece el saldo del último estado
      de cuenta (menos lo pagado desde entonces). Marca <i>Mantener el pago de la tarjeta en mi calendario</i> para tener el pago en
      Facturas y depósitos cada mes en el día de pago. Registrar un pago programado a una tarjeta llevada por saldo del estado
      (su propio pago, una transferencia a ella o uno desde otro de tus entornos) puede incluir el estado de cuenta.</p>
      <p><b>En qué mes cuenta el gasto con tarjeta:</b> en el que se registra por primera vez. En una tarjeta donde ingresas cada
      compra, un cargo cuenta cuando se hace. En una tarjeta llevada por saldo del estado de cuenta, el estado cuenta cuando cierra.
      Un pago a una tarjeta de solo datos cuenta cuando se paga, porque el pago es el primer registro de ese gasto.</p>
      <p><b>Una tarjeta para un solo tipo de gasto</b> (gastos elegibles de HSA, donativos, un negocio): elígelo en
      <i>¿Para qué se usa esta tarjeta?</i>. Sus cargos y estados de cuenta van solos a esa categoría.</p>
      <p><b>Último día del mes:</b> ingresa 31 como día de corte o de pago. Los meses más cortos usan su último día;
      29 y 30 funcionan igual en febrero.</p>` },
    receipts: { title: "Recibos y otros archivos", body: `
      <p>Guarda una foto del recibo, o un PDF (una factura, una garantía, una cuenta médica para tu HSA), con el movimiento al que
      pertenece.</p>
      <ul>
        <li><b>En un teléfono:</b> debajo de un movimiento nuevo, <b>📷 Tomar una foto</b> abre la cámara; la foto se adjunta al
          presionar Registrar. <b>Elegir una foto o archivo</b> toma uno que ya tienes.</li>
        <li><b>Después:</b> elige el movimiento en el registro y luego <b>Recibos</b> para agregar más, abrirlos, descargarlos o
          quitarlos. Los movimientos con algo adjunto muestran un clip.</li>
        <li><b>Documentos guardados con una cuenta:</b> en una tarjeta en la que solo registras estados de cuenta y pagos, no hay
          movimiento para la TV que compraste. Elige <b>Documentos</b> en la página de la cuenta para guardar el recibo, la garantía
          o el contrato con la cuenta misma, con la fecha a la que corresponde.</li>
        <li><b>Notas y palabras clave:</b> ponle a cualquier archivo una nota corta ("TV, garantía 2 años, serie 12345") al
          agregarlo, o después debajo de él. Todo lo que escribes se guarda al salir del campo.</li>
        <li><b>Archivos</b> (en el menú) lista cada recibo y documento de este entorno, los más recientes primero. Busca por
          cualquier palabra de la nota, el nombre del archivo, el beneficiario o la cuenta; limítalo a una cuenta o un periodo;
          haz clic en una columna para ordenar.</li>
        <li>Las fotos se reducen antes de enviarse (unos 400 KB en lugar de varios MB); un PDF puede pesar hasta 20 MB.</li>
        <li>Los archivos se guardan en la carpeta de datos y van en cada respaldo, incluido Nextcloud.</li>
        <li>Eliminar un movimiento aparta sus archivos por 60 días, así que deshacer la eliminación (Historial) los recupera.</li>
              <li><b>Entorno:</b> Archivos muestra los archivos de los entornos a la vista arriba en la página; desmarca algunos para acotar, o <i>Todos</i> para cada uno de ellos. Uno siempre queda marcado.</li>
      </ul>` },
    paystubs: { title: "Pagos de nómina y recibos", body: `
      <p>Registra un pago de nómina con lo que sepas. El <b>sueldo neto</b> (lo que llegó a tu banco) es suficiente; el sueldo bruto
      y las deducciones del recibo pueden venir ahora o después. En la cuenta a la que llega el pago, elige <b>Pago de nómina…</b>
      arriba de la línea de registro. Solo el sueldo neto es obligatorio.</p>
      <ul>
        <li><b>Otras deducciones:</b> cuando agregas el sueldo bruto, lo que no esté detallado (bruto menos neto menos las
          deducciones que escribiste) se muestra y se guarda como <b>Otras deducciones</b>. Detalla tanto o tan poco como quieras;
          en 0 todo está detallado. Si las deducciones suman más que el bruto menos el neto, el recibo no se puede guardar hasta
          que los montos cuadren.</li>
        <li><b>Agregado después de impuestos:</b> dinero en el sueldo neto que no es sueldo (un reembolso de gastos, una devolución).
          Agrégalo en <b>+ Algo agregado después de impuestos</b> para que no oculte una deducción.</li>
        <li><b>Pagos de nómina programados:</b> en Facturas y depósitos, marca <b>Es un pago de nómina</b> en el depósito (su monto
          es el sueldo neto, o su promedio). Cuando vence, <b>Registrar</b> ofrece <b>Registrar solo el sueldo neto</b> o
          <b>Llenar el recibo de nómina</b>.</li>
        <li><b>Agregar detalles después:</b> un pago registrado solo con su sueldo neto aparece marcado como <b>Pago de nómina</b>
          en el registro; ábrelo y elige <b>Agregar detalles del recibo de nómina</b>. Lo que el recibo deposita en esa cuenta debe ser el monto ya registrado.</li>
        <li><b>Lo que falta se marca:</b> MoneyThistle aprende lo habitual de cada empleador (solo neto, bruto y neto, o cada
          impuesto y deducción) a partir de sus últimos pagos. Un pago con menos de lo habitual muestra <b>⚑</b> en el registro
          (<i>falta el sueldo bruto</i>, <i>falta: Medicare</i>, o <i>$220.00 sin detallar</i> cuando los recibos de ese empleador
          suelen estar totalmente detallados), y el informe fiscal de fin de año los lista en <b>Pagos de nómina por revisar</b>.
          Si bruto y neto es lo habitual, Otras deducciones nunca se marcan; si solo neto es lo habitual, nada se marca.
          <b>Completo así</b> deja de marcar uno que no tendrá más detalle.</li>
        <li>Cada impuesto o deducción va a una categoría (Impuesto federal sobre la renta, Seguros : Salud…) o a una de tus cuentas
          (un 401(k), una HSA), donde aparece como dinero que entra. ¿No llevas esa cuenta en MoneyThistle? Usa <b>Ahorros e inversiones</b>
          (Plan de jubilación, Cuenta de salud) en su lugar. Cada recibo nuevo empieza como copia del anterior;
          para seguir el orden de tu recibo, abre el 🔒 sobre las líneas y arrastra una línea por su asa (en el teléfono, ▲ ▼; Alt+↑ ↓ funciona siempre).</li>
        <li><b>Pago depositado en más de una cuenta</b> ($250 a ahorros, $3,210.14 a cheques): en <i>Depositado en</i>,
          elige <i>+ Agregar una cuenta</i> e ingresa lo que llegó a cada una. El pago neto es su total. También funciona
          solo con el pago neto. El monto de un pago programado puede ser el total o lo que llega a su propia cuenta. Un depósito programado también puede tener varias cuentas (Facturas y depósitos, <i>+ Agregar una cuenta</i>), cada
          una con un monto fijo o el promedio de lo que recibió antes; se registran juntas.</li>
        <li>En el presupuesto, un pago de nómina cuenta por su sueldo neto. Los informes muestran cada línea, y el informe fiscal
          de fin de año muestra bruto vs neto de cada empleador.</li>
      </ul>` },
    bills: { title: "Facturas y depósitos (el calendario)", body: `
      <p>Todo lo que se repite: facturas, pagos de nómina, transferencias a ahorros, pagos de préstamo y de tarjeta. Cada elemento
      tiene una cuenta, un monto y una frecuencia, de diaria a anual (o solo una vez). Un elemento mensual puede caer el
      <b>último día del mes</b>. Para agregar uno, elige <b>Nuevo ▾</b> y el tipo: una factura, un depósito o una transferencia
      (el tipo aún se puede cambiar en la ventana). Al registrar una ocurrencia puedes elegir otra cuenta solo esa vez
      (un pago de nómina depositado en Ahorros un mes): sigue contando como de ese elemento, que conserva su propia
      cuenta, la que usa Lo que viene.</p>
      <ul>
        <li><b>Registrar</b> anota el siguiente en el registro (puedes cambiar antes el monto y la fecha); para saltar uno que no pasó,
          elige <b>Omitir esta vez</b> en esa misma ventana (se ofrece para el siguiente que vence, a la izquierda de todo en sus botones, lejos de Registrar). Puede ir con un recibo, estado de cuenta o recibo de nómina: elige <b>Agregar un recibo o archivo</b>
          (o <b>Tomar una foto</b> en un teléfono) antes de registrar.</li>
        <li><b>Dividir por categoría</b> (facturas y depósitos): cuando un pago cubre varios tipos de gasto esta vez (una
          compra que es supermercado y hogar), abre <i>Dividir por categoría</i> en la ficha de registro. La categoría del
          elemento empieza con todo el monto; cada categoría que agregas saca su parte de él, y el resto queda ahí (una
          parte mayor que el monto no se puede guardar). Queda como un pago dividido; el elemento sigue con una sola
          categoría, y la próxima vez vuelven las mismas categorías, con los montos en blanco. Las transferencias (pagos de
          tarjeta incluidos: el registro de la tarjeta tiene las categorías), los pagos de préstamo y las nóminas no se
          dividen así.</li>
        <li><b>Pagos de préstamo</b>, desde el botón Pagar del préstamo o desde aquí, cuentan como registrados como
          cualquier elemento: aparecen en su historial, y eliminar uno hace que ese pago vuelva a vencer.</li>
        <li><b>Monto variable:</b> el calendario espera el promedio de los últimos registrados.</li>
        <li><b>Automático ⟳:</b> marca los elementos que pasan solos (pago automático, depósito directo). Elige
          <i>registrarlo por mí</i> y MoneyThistle registra cada uno en su fecha, marcado con ⟳ en el registro.</li>
        <li>El Inicio lista lo que vence pronto; Informes → Lo que viene usa el calendario para pronosticar saldos.</li>
        <li><b>Próximamente</b> muestra cada vez que un elemento ocurre en los días elegidos. Solo el primero se puede registrar u omitir; los siguientes muestran lo que viene.
          La cuenta con más movimientos va primero. En una pantalla ancha las tarjetas llenan dos columnas de igual altura; en una más angosta, una sola.
          Debajo de cada elemento: qué es, y luego cada cuánto ocurre.</li>
        <li><b>Mostrar automáticos</b> (marcado) incluye también lo automático; desmárcalo para ver solo lo que necesita tu atención. Tu elección se recuerda en todos tus dispositivos.</li>
        <li><b>Pagar esta factura ↗</b> abre el sitio donde se paga: escríbelo en <i>Más opciones</i> (<i>Sitio para pagarla</i>). Los pagos de tarjeta y de préstamo usan el sitio de los detalles de la tarjeta o del préstamo.
          Los depósitos y transferencias tienen <b>Ver cuenta ↗</b>, al sitio de la cuenta. Los dos están en la ventana que abre <b>Registrar</b> (en Inicio, Facturas y depósitos y Agregar rápido; las filas solo tienen Registrar):
          el sitio se abre en una pestaña nueva y la ventana sigue abierta tal como estaba, para pagar, volver y elegir <b>Registrar</b>.</li>
        <li><b>Un promedio:</b> haz clic en el monto promedio de un elemento programado para ver los montos de los que sale, con sus fechas.</li>
              <li><b>Los pagos de tarjeta</b> son transferencias y facturas a la vez: llevan las dos etiquetas, en el color de las facturas, y <b>Pagar esta factura ↗</b> abre el sitio de la tarjeta, sin importar cómo se programó el pago (por los detalles de la tarjeta o como transferencia, también desde otro entorno).</li>
              <li><b>Una transferencia con otro entorno</b> también se puede programar desde el registro: abre el movimiento y elige <b>Programar…</b>.</li>
      </ul>
      <p>Colores y símbolos: el dinero que entra es verde <b>+</b>, el que sale es naranja <b>−</b>, los movimientos entre tus
      propias cuentas son azules <b>⇄</b>.</p>` },
    budget: { title: "El presupuesto", body: `
      <p>Dos estilos; cambia con los botones arriba en la página Presupuesto:</p>
      <ul>
        <li><b>Por categoría:</b> cada categoría del presupuesto tiene un monto mensual. Deja una en 0 y espera lo que tu
          calendario tenga para ella ese mes. Los gastos se muestran en cada línea conforme ocurren.</li>
        <li><b>Por elementos programados:</b> para quien no lleva categorías. Cada factura, depósito y transferencia del calendario
          es una línea: lo esperado este mes y lo ya registrado.</li>
              <li><b>Las barras:</b> la raya en cada barra marca en qué punto del mes estás. Una barra que la pasa dice <i>adelantado al ritmo</i>
          (gastas más rápido de lo que avanza el mes); pasado el presupuesto, la barra se ve rayada y Restante queda negativo.</li>
        <li><b>Fuera del presupuesto:</b> lo gastado este mes en categorías sin línea de presupuesto aparece como un solo monto bajo los totales. Ábrelo para ver esas categorías y las cuentas de donde salió el dinero; una cuenta abre su registro de ese mes. No se añade nada al presupuesto por ti.</li>
      </ul>
      <p>Los pagos de préstamo cuentan completos (capital, intereses y depósito en garantía juntos). Los recibos de nómina cuentan
      por su sueldo neto. Algo registrado antes con fecha del mes siguiente cuenta en el mes siguiente; el presupuesto lo señala.</p>` },
    reports: { title: "Informes", body: `
      <ul>
        <li><b>A dónde va / de dónde viene el dinero:</b> totales por categoría en un periodo. Haz clic en una para ver sus movimientos.</li>
        <li><b>Ingresos vs. gastos:</b> mes a mes durante el último año.</li>
        <li><b>Patrimonio neto en el tiempo:</b> todo lo que tienes menos todo lo que debes, mes a mes.</li>
        <li><b>Lo que viene:</b> el saldo de cada cuenta día a día desde el de hoy, con los movimientos ya registrados para fechas futuras y tu calendario, cada uno en su fecha. Marca cuentas para dibujarlas;
          haz clic en un elemento programado para marcar su día.</li>
        <li><b>Impuestos:</b> ver <a href="#/help/taxes">el informe fiscal de fin de año</a>.</li>
              <li><b>Distinguir líneas y porciones sin color:</b> cada línea de la proyección tiene su propio trazo y un
          número al final, que la lista bajo el gráfico nombra (Total al final); las porciones de un gráfico circular llevan los números de la lista de al lado.</li>
      </ul>
      <p>Se incluyen las cuentas compartidas con este entorno.</p>` },
    taxes: { title: "El informe fiscal de fin de año", body: `
      <p>Informes → <b>Impuestos</b> reúne todo lo que está en categorías marcadas como <b>Relacionado con impuestos</b> (se define
      en Categorías) de un año calendario, con cada movimiento listado: ingresos y luego deducciones y gastos. Descárgalo como hoja
      de cálculo o imprímelo (o guárdalo como PDF) para tu contador.</p>
      <ul>
        <li><b>Sueldo:</b> con recibos de nómina registrados, bruto vs neto de cada empleador y cada impuesto y deducción.
          No hay que escribir el W-2: compara estos totales con el W-2 que envía tu empleador.</li>
        <li><b>Cuentas de ahorro para la salud (HSA):</b> marca una cuenta como HSA en sus detalles e indica quién deposita.
          El informe suma tus aportaciones después de impuestos (deducibles) y las de antes de impuestos (del empleador o la
          nómina, en tu W-2) en <i>todas</i> tus HSA, las compara con el límite anual que ingresas y lista los retiros. Tus propias
          aportaciones hechas del 1 de enero al 15 de abril pueden contar para el año anterior.</li>
        <li><b>Otras monedas:</b> el informe se queda en la moneda principal; las cuentas en otras monedas se listan para que sumes
          esos montos con los tipos de cambio oficiales.</li>
      </ul>
      <p>Es un resumen para comparar con tus formularios fiscales, no asesoría fiscal.</p>` },
    promos: { title: "Herramientas: el control de saldos promocionales", body: `
      <p><b>Herramientas</b> reúne herramientas independientes que usas de vez en cuando, aparte del día a día (Cuentas,
      Facturas y depósitos, Presupuesto, Informes). Cada una responde una pregunta con cifras que ya están en MoneyThistle. La
      primera es el <b>control de saldos promocionales</b>: cuánto pagar cada mes para que cada saldo promocional de tus
      tarjetas (una compra al 0 % hasta una fecha, por ejemplo) quede saldado antes de que termine su promoción.</p>
      <p>Esta herramienta está pensada para revisarse con frecuencia, cada vez que programas un pago. Actualiza cada saldo cuando cambie y paga el monto que muestre en ese momento. Está hecha para las promociones habituales al 0 % de las tarjetas, cortas y contadas en meses. Para un pago largo de monto fijo, te servirá mejor una cuenta de préstamo al 0 %, porque su pago es el mismo cada mes.</p>
      <p>Cada herramienta tiene su pestaña. En Herramientas, Informes y Configuración, la <b>☆</b> junto a una pestaña la hace la
      predeterminada de esa página: una nueva pestaña del navegador abre la página ahí (en su primera pestaña si nada tiene
      estrella). En una pestaña que ya usas, se reabre donde la dejaste. Haz clic de nuevo en la estrella para quitarla.</p>
      <ul>
        <li><b>Lo que escribes:</b> el nombre de cada promoción, su saldo actual y su fecha de fin, bajo la cuenta donde está:
          una tarjeta en MoneyThistle, o simplemente un nombre que escribes. Mantén cada saldo al día a mano, como el valor de
          un bien; la fecha a su lado dice cuándo lo actualizaste, para que una cifra vieja se vea vieja. Guardar el saldo pone
          esa fecha en hoy, aunque el monto sea el mismo de antes; cambiar lo demás, no. Los saldos son valores, sin signo.</li>
        <li><b>La fecha de fin:</b> no puede ser una fecha que ya pasó. Una a más de 12 meses se guarda una vez que la confirmas (el formulario indica la fecha y los meses que quedan).</li>
        <li><b>Cómo se calcula el pago:</b> los meses restantes son los días que faltan hasta la fecha de fin divididos entre
          30, redondeados hacia abajo; el pago mensual es el saldo actual dividido entre esos meses (redondeado al centavo
          hacia arriba). Redondear hacia abajo salda el monto alrededor de un mes antes: una promoción de 12 meses se paga en
          11. El pago se vuelve a calcular con el saldo actual cada vez que se muestra, así que atrasarse lo sube: el mismo
          saldo un mes después se divide entre menos meses.</li>
        <li><b>Menos de un mes</b> (o la fecha de fin ya pasada): el pago es todo el saldo restante, y la promoción lo dice
          claramente: págalo ya, antes de que empiecen los intereses. Una promoción nunca queda en cero: guardar un saldo
          de cero la quita, después de que lo confirmes.</li>
        <li><b>Los totales:</b> el total promo de cada cuenta (lo que sus promociones necesitan cada mes) y, arriba, el total
          de todas: todo el pago promocional del mes en una cifra. Las cuentas en otras monedas cuentan a su tipo aproximado
          (marcado ≈), como en todo lo demás.</li>
        <li><b>El monto probable fuera de promoción:</b> para una tarjeta en MoneyThistle con un estado de cuenta registrado,
          el control lee el último saldo del estado de esa tarjeta y le resta los saldos promocionales de la tarjeta. Lo que
          queda es probablemente la parte que generará intereses de inmediato si no se paga completa: probable, porque se
          calcula con cifras que escribiste. El <b>pago sugerido</b> de la tarjeta es el total promo más ese monto probable
          fuera de promoción. Sin estado de cuenta registrado, no aparece ninguno de los dos.</li>
      </ul>
      <p><b>El pago es un mínimo.</b> El pago de cada promoción es lo menos a considerar para ella. Lo que pagas a la tarjeta es
      el total promo más cualquier saldo fuera de promoción que venza este mes. Pagar solo la parte fuera de promoción un mes
      evita intereses sobre ella, pero salta un mes de avance en las promociones, y sus pagos crecen después para cumplir aun
      así el plazo.</p>
      <p><b>Un ejemplo.</b> Algunos emisores de tarjetas dan automáticamente a las compras grandes un plazo fijo para pagarlas,
      mientras que las compras pequeñas en la misma tarjeta deben pagarse el mismo mes para evitar intereses. Así, el pago real
      del mes es el total calculado de las promociones más el monto completo de las compras pequeñas de ese mes.</p>
      <p>El control solo guarda sus propias notas. No busca nada, no modela ningún interés (las condiciones de interés te toca
      revisarlas) y nunca cambia una cuenta, un movimiento ni un elemento programado, ni siquiera al leer el estado de una
      tarjeta o quitar una promoción. Sus notas se guardan con el entorno y sus copias de seguridad.</p>` },
    loancalc: { title: "Herramientas: la calculadora de préstamos", body: `
      <p>La <b>Calculadora de préstamos</b> de Herramientas calcula un préstamo que aún no tienes, antes de solicitarlo: prueba
      un préstamo más largo o más corto, u otra tasa, y mira cómo cambia el pago. No se guarda nada.</p>
      <ul>
        <li><b>Sé el precio:</b> escribe el precio o el monto del préstamo (y cualquier enganche o entrega) para ver cada pago.</li>
        <li><b>Sé el pago que me alcanza:</b> escribe el pago para ver el precio que puede pagar.</li>
        <li>Con la tasa, los años y cada cuánto pagarías, muestra cada pago, cuántos son, el monto del préstamo, el precio, los
          intereses durante el préstamo, el total de los pagos y la <b>fecha de liquidación</b>. Abre el <b>Calendario de pagos</b>
          para ver cada pago: su fecha, el capital, los intereses y el saldo que queda.</li>
        <li>El último pago toma lo que dejó el redondeo al centavo, así que el préstamo termina a tiempo. Cuando es distinto,
          <b>Desglose</b> lo dice: tantos pagos de un monto y 1 pago de otro. Si el pago no cubre los intereses, dice que el
          préstamo nunca quedaría pagado. Llega hasta 1200 pagos.</li>
        <li><b>Fecha del primer pago</b> (opcional): el calendario y la fecha de liquidación empiezan ahí. En blanco, el primer
          pago es hoy; el monto del pago es el mismo en ambos casos.</li>
        <li>Escribe la tasa con punto o con coma (5.5 o 5,5); pon 0 para un préstamo sin intereses. Una tasa en blanco no se toma
          como 0 %. Cuando el enganche cubre todo el precio, lo dice: no hay préstamo que calcular.</li>
        <li>Es una estimación: no incluye impuestos de venta, comisiones ni seguros, y los prestamistas redondean un poco distinto.</li>
        <li>¿Tomaste el préstamo? <b>Crear este préstamo…</b> crea la nueva cuenta de préstamo con estos términos ya puestos.</li>
      </ul>
      <p>El enlace <b>Calculadora de préstamos</b> debajo de la lista de cuentas en la página Cuentas también la abre.</p>` },
    extrapay: { title: "Herramientas: el explorador de pagos extra", body: `
      <p>El <b>Explorador de pagos extra</b> de Herramientas muestra qué haría pagar más en un préstamo que tienes: cuándo quedaría
      pagado y cuántos intereses costaría, junto a cómo está ahora. No se guarda nada, y nada cambia en el préstamo.</p>
      <ul>
        <li><b>Cómo llegar:</b> ábrelo en Herramientas y elige el préstamo, o elige <b>¿Y si…?</b> en la página del préstamo.
          <b>Volver al préstamo</b> te lleva al préstamo de donde viniste; abierto desde Herramientas, <b>Ir al préstamo</b> abre el elegido.</li>
        <li><b>Extra al capital, una vez:</b> va con el primer pago en su fecha o después.</li>
        <li><b>Extra al capital en cada pago:</b> el mismo monto agregado cada vez que pagas.</li>
        <li><b>Extra al capital, repetido:</b> un monto que vuelve cada mes, cada tres meses, cada 6 meses o cada año desde la fecha
          que indiques, como un bono anual. Cada uno va con el primer pago en su fecha o después.
          Si la fecha de inicio ya pasó, cuenta desde el próximo pago, porque los anteriores nunca se pagaron.</li>
        <li>Si llenas más de uno, todos cuentan juntos.</li>
        <li><b>Cada cuánto pagas</b> y <b>Cada pago:</b> prueba dos veces al mes, cada dos semanas, u otro monto. Un pago mensual se divide en
          mitades de modo que cada vencimiento se siga pagando completo: una mitad antes del vencimiento y la otra ese día. Si ya no hay tiempo para la primera
          mitad, tu próximo pago sigue siendo el completo y las mitades empiezan después. Si pagas al menos lo mismo que ahora, el préstamo nunca termina más tarde de lo que terminaría hoy.</li>
        <li>La respuesta muestra la fecha en que queda pagado, los pagos restantes y los intereses, ahora y con tus cambios, y
          cuántos meses antes es. Abre el <b>Calendario de pagos</b> para ver cada pago.</li>
      </ul>
      <p>Cuenta solo capital e intereses, no el depósito en garantía (escrow). Los prestamistas varían: pregunta al tuyo antes de cambiar cómo pagas.</p>` },
    refinance: { title: "Herramientas: el punto de equilibrio de refinanciar", body: `
      <p>El <b>Punto de equilibrio de refinanciar</b> de Herramientas te ayuda a decidir si conviene refinanciar un préstamo que
      tienes. No se guarda nada, y el préstamo no cambia.</p>
      <ul>
        <li>Elige el préstamo y escribe la nueva tasa de interés, el número de pagos (empieza en los que te quedan) y los gastos de
          cierre.</li>
        <li>Pone lado a lado tu préstamo como está y el refinanciamiento: el pago, los pagos restantes, la fecha de liquidación, el pago final,
          los intereses y el total por pagar, y lo que ahorrarías. En cada fila, ✓ marca lo mejor y ✗ lo peor.</li>
        <li><b>Gastos de cierre:</b> en cuanto escribes alguno, aparecen dos columnas más. Una incluye los gastos en el préstamo nuevo: no pagas nada en
          efectivo y los devuelves con intereses. La otra pone ese mismo dinero en el capital del préstamo que tienes, como pago extra. Debajo de las
          cifras dice si gana tu capital o el refinanciamiento pagado en efectivo, y por cuánto.</li>
        <li><b>Punto de equilibrio:</b> el primer pago en que los pagos más bajos compensan los gastos de cierre, pagados en efectivo. Si el pago nuevo no es más bajo,
          el préstamo nuevo termina antes, o refinanciar te cuesta más en total, dice que el refinanciamiento no llega al punto de equilibrio.</li>
        <li><b>Total y ahorro:</b> el total del refinanciamiento pagado en efectivo incluye los gastos de cierre, y lo que ahorra son los intereses ahorrados menos esos gastos.
          El ahorro siempre se mide contra dejar tu préstamo actual como está y no hacer ningún pago extra.</li>
        <li><b>Otro número de pagos:</b> un préstamo más largo puede bajar el pago y aun así costar más en total, así que muestra lo que cuesta cada préstamo en toda su vida.</li>
        <li><b>Ir al préstamo</b> abre el préstamo elegido.</li>
        <li>Lo que escribes aquí, en la Calculadora de préstamos y en el Explorador de pagos extra se queda mientras esta pestaña del navegador
          siga abierta: puedes ir a ver una cuenta y volver. Cerrar la pestaña o cerrar sesión lo borra.</li>
      </ul>
      <p>Cuenta solo capital e intereses, no el depósito en garantía (escrow), y los prestamistas redondean un poco distinto.</p>` },
    import: { title: "Importar desde tu banco", body: `
      <p>En el registro de una cuenta, elige <b>Importar archivo</b> y un archivo descargado del sitio de tu banco:
      <b>OFX, QFX o QBO</b> (lo mejor: traen los identificadores del propio banco), <b>CSV</b> (una hoja de cálculo con columnas
      Fecha y Monto, o Débito/Crédito) o <b>QIF</b>.</p>
      <p>Antes de agregar algo ves una revisión: los movimientos que coinciden con uno que ya tienes (mismo monto en pocos días) se
      emparejan en vez de duplicarse; una línea igual a un movimiento que ya está en el registro se omite, una por cada
      movimiento; tú decides el resto. Dos líneas iguales en el archivo se agregan las dos, marcadas para revisarlas. Importar el
      mismo archivo dos veces no agrega nada.</p>
      <p>Se reconocen los encabezados CSV en inglés, francés, español y portugués. Cuando no dicen qué columna es cuál, eliges tú
      las columnas (una por campo), y MoneyThistle puede recordar tu elección para los archivos con los mismos encabezados. Un
      movimiento QIF dividido entre categorías llega como un solo movimiento dividido.</p>
      <p>Para cualquier CSV, la revisión tiene <b>Revisar las columnas…</b>: la misma pantalla de columnas, con las columnas en uso (reconocidas por los encabezados o recordadas). Cambia una columna y elige <b>Continuar</b> para ver de nuevo la revisión con ella; <b>Cancelar</b> vuelve a la revisión tal como estaba.</p>
      <p>Las fechas como 05/12/2026 se leen igual en todo el archivo: con el día primero cuando alguna de sus fechas solo puede llevar el
      día primero (13/12/2026); si no, según el idioma de sus encabezados (encabezados en francés, español o portugués quieren decir día
      primero), luego tu ajuste Estilo de fecha y luego el idioma de la aplicación. La revisión dice cómo se leyeron, con una de sus fechas
      como ejemplo. Cámbialo en <b>Revisar las columnas…</b> (se recuerda con las columnas), o en la misma revisión para un archivo QIF.</p>
      <p>Las líneas de un CSV que no son movimientos, como los encabezados repetidos a mitad del archivo o una línea Total al final, se
      omiten y aparecen en <b>filas omitidas</b> en la revisión, cada una con su número de línea, el motivo y su texto. Un signo menos
      después del número (59.99-) o los paréntesis indican dinero que sale. Un CSV exportado de MoneyThistle vuelve con sus marcas de
      compensado y conciliado, y sus movimientos divididos siguen divididos.</p>
      <p>Si el registro cambia entre la revisión e <b>Importar estos</b> (por ejemplo, se borra un movimiento con el que coincidiría), no
      se importa nada y la revisión se abre de nuevo tal como están las cosas ahora.</p>` },
    "move-in": { title: "Mudarse desde otro programa", body: `
      <p>Configuración → <b>Traer todo desde otro programa…</b> trae cada cuenta y su historial de una vez.</p>
      <ul>
        <li><b>Microsoft Money:</b> Archivo → Exportar, una vez por cuenta (Loose QIF sirve). Elige todos los archivos juntos;
          cada cuenta toma su nombre real del saldo inicial, y las transferencias entre ellas se emparejan.</li>
        <li><b>Quicken, Moneydance, KMyMoney, HomeBank, Money Manager Ex, Banktivity:</b> exporta todo a un archivo QIF.</li>
        <li><b>YNAB, GnuCash, Actual Budget, Mint, Firefly III:</b> su exportación CSV de todas las transacciones. Cualquier otro CSV
          sirve si tiene columnas Cuenta, Fecha, Beneficiario, Categoría y Monto.</li>
      </ul>
      <p>Primero ves lo que hay en el archivo: cada cuenta con sus movimientos, fechas y saldo, y las categorías que agregaría.
      Para cada cuenta elige una cuenta nueva, una que ya tienes, o dejarla fuera. Nada cambia hasta <b>Importarlo</b>.</p>
      <p>Viene: cuentas, saldos iniciales, categorías, beneficiarios y cada transacción con sus divisiones, transferencias y marcas
      de conciliado. No viene: facturas programadas, presupuestos y posiciones de inversión. Los movimientos que ya están en una
      cuenta que eliges no se agregan dos veces. Haz un respaldo antes; la descarga del banco de una sola cuenta sigue pasando por
      <a href="#/help/import">Importar archivo</a>.</p>
      <p>También se leen los archivos guardados en UTF-16 (el "Texto Unicode" de Excel). Un movimiento dividido con un importe de división
      que no se puede leer entra entero, sin su división, y la vista previa y el resultado dicen cuántos.</p>
      <p>Para volver a armar tu calendario, abre un registro y haz clic en una factura, un sueldo o una transferencia que se repite, y luego
      en <b>Programar…</b>. Se llena un nuevo elemento programado a partir de ese movimiento: el beneficiario, la cuenta, la categoría y
      el monto, y la frecuencia y la próxima fecha según los otros movimientos del mismo beneficiario en esa cuenta (un monto que
      cambia queda como variable, por su promedio). Revísalo y guárdalo.</p>
      <p>Un préstamo o hipoteca llega como una simple cuenta de préstamo, sin su tasa ni su pago. Ábrela y elige
      <b>Configurar los detalles del préstamo…</b>: se completan a partir de sus pagos (revísalos con un estado de cuenta), y
      entonces tiene su calendario de pagos, la fecha en que queda pagado y <b>¿Y si…?</b>. Su registro y su saldo quedan como están.</p>` },
    history: { title: "Historial de cambios y deshacer", body: `
      <p>MoneyThistle registra cada movimiento, elemento programado, cuenta, categoría y monto del presupuesto que se agrega,
      cambia o elimina: quién lo hizo, cuándo, en qué entorno y cómo estaba antes y después. Se guarda un año y va en cada respaldo.</p>
      <ul>
        <li><b>Todo:</b> Personas → <b>Historial de cambios</b> (o Configuración → Tus datos). Filtra por entorno o persona, o busca.</li>
        <li><b>Un movimiento:</b> haz clic en él en el registro y luego en <b>Historial</b>.</li>
        <li><b>Deshacer:</b> los cambios en movimientos y elementos programados los puede deshacer cualquiera que pueda cambiar ese
          entorno: un movimiento agregado se va, uno cambiado vuelve a como estaba, uno eliminado regresa (una transferencia con sus
          dos lados). Si se cambió otra vez después, deshaz primero el cambio más reciente. Para lo demás, restaura un respaldo.</li>
      </ul>` },
    allenvs: { title: "Ver varios entornos juntos", body: `
      <p>El botón de arriba en la página elige lo que está a la vista: un entorno (todas sus cuentas), una cuenta compartida
      contigo, o una <b>vista</b>, varios de ellos juntos. Inicio, Cuentas, Facturas y depósitos, Presupuesto, Informes, Archivos y el
      seguimiento muestran lo que está a la vista, y la búsqueda solo abarca eso.</p>
      <ul>
        <li><b>Todo</b> es cada entorno y cuenta compartida que tienes, incluidos los que se agreguen después. No se puede cambiar.</li>
        <li><b>+ Nueva vista:</b> escribe un nombre y presiona Enter. Empieza con lo que está a la vista y queda elegida. Mientras una
          vista está elegida, las casillas junto a los entornos y las cuentas compartidas la cambian al instante. Una vista siempre conserva al menos uno.</li>
        <li><b>Cambiar el nombre, eliminar o reordenar</b> una vista: haz clic derecho sobre ella, o mantenla presionada en un teléfono. Reordenar
          muestra ▲ ▼ y asas para arrastrar; <b>Listo</b> guarda el nuevo orden.</li>
        <li><b>Tu propio orden:</b> haz clic derecho en un entorno o una cuenta compartida (o mantenlo presionado) para reordenarlos igual.
          Cada uno se mueve solo dentro de su grupo: tus entornos siguen antes que los compartidos contigo.</li>
        <li><b>★ Favorito:</b> pon una estrella a una vista, un entorno o una cuenta compartida; una nueva pestaña del navegador
          se abre ahí (sin estrella, en lo último que elegiste). Uno a la vez; el que tiene estrella va primero en su grupo. Cada
          pestaña del navegador guarda su propia elección: cambiarla en una no cambia otra.</li>
        <li>Todo se suma en lo que está a la vista; cada elemento muestra en qué entorno está, y los totales en monedas distintas muestran
          cada uno el suyo. Una cuenta compartida entre dos entornos a la vista cuenta una vez.</li>
        <li>Abrir algo de otro entorno no cambia lo que está a la vista. Una cuenta nueva, con varios entornos a la vista, te pregunta
          en cuál va, sin nada elegido de antemano. Una factura, un depósito o una transferencia va donde está su cuenta: la que
          paga o, en un depósito, la que lo recibe.</li>
        <li>Una transferencia entre dos entornos muestra sus dos cuentas en cualquiera de ellos. Para cambiarla o eliminarla, ten
          las dos a la vista (Todo lo tiene todo) y permiso para cambiar las dos.</li>
        <li>El presupuesto combinado es para ver: las líneas con la misma categoría se suman. Los montos del presupuesto se definen
          en cada entorno.</li>
      </ul>` },
    signin: { title: "Inicio de sesión y contraseñas olvidadas", body: `
      <p>Cada persona tiene su propio acceso. Cambia tu nombre, correo o contraseña en <b>Personas → Tu acceso</b>.</p>
      <ul>
        <li><b>Elegir una contraseña:</b> al menos 12 caracteres, y que no sea una de las contraseñas muy comunes de la lista que MoneyThistle lleva consigo (lo comprueba en esta computadora; no se envía nada a ninguna parte). No se exigen símbolos ni números, salvo que un administrador los pida: unas cuantas palabras sin relación entre sí hacen una buena contraseña. Una contraseña elegida antes de estas reglas sigue funcionando; se aplican la próxima vez que se cambie.</li>
        <li><b>Lo que una contraseña no puede tener:</b> 4 o más teclas seguidas de una fila del teclado (como qwer, asdf o 7890, en un sentido o en el otro, en las distribuciones de teclado habituales), el mismo carácter 3 o más veces seguidas (como aaa), o 4 o más letras o números en orden (como abcd o 9876). Esto se aplica siempre. Un administrador también puede fijar la longitud mínima (nunca menos de 8) y exigir un símbolo, un número, una letra mayúscula o una minúscula, en <b>Configuración → Personas y acceso → Reglas de las contraseñas</b>; están desactivadas al principio. Cuando se rechaza una contraseña, el mensaje dice qué regla no cumple.</li>
        <li><b>Mantener la sesión en este dispositivo:</b> si lo marcas al entrar, sigues dentro 30 días, también después de
          reiniciar la computadora. Sin marcar (mejor en dispositivos compartidos), la sesión se cierra al cerrar el navegador, o
          tras una hora sin uso. <b>Cerrar sesión</b> la termina de inmediato.</li>
        <li><b>¿Olvidaste tu contraseña?</b> En la página de inicio de sesión elige <i>¿Olvidaste tu contraseña?</i>. Si tu acceso
          tiene correo y un administrador configuró el correo (Configuración → Notificaciones), MoneyThistle te envía un enlace
          para elegir una nueva. El enlace sirve una vez, por 30 minutos, desde tu red de casa o Tailscale.</li>
        <li><b>¿Sin correo?</b> Cualquier administrador puede ponerte una contraseña nueva en Personas.</li>
        <li><b>El único administrador, sin acceso:</b> en la computadora o servidor donde corre MoneyThistle, ejecuta
          <code>python main.py --reset-password TU-USUARIO</code> en su carpeta (con Docker:
          <code>docker exec -it moneythistle python main.py --reset-password TU-USUARIO</code>).
          <code>--list-users</code> muestra los nombres de usuario.</li>
      </ul>
      <p>Cada vez que cambia una contraseña, todos los dispositivos que la usan cierran sesión, y la persona recibe un correo avisando (si tiene dirección).</p>` },
    quick: { title: "Agregar rápido en tu teléfono", body: `
      <p>En un teléfono, el botón redondo <b>+</b> (o la dirección <code>#/quick</code>) abre una pantalla hecha para un pulgar:
      elige dinero que sale, que entra o un movimiento entre cuentas, escribe el monto, el beneficiario y la cuenta, y guarda.
      Lo que vence hoy también se puede registrar desde ahí.</p>
      <p>Agrega MoneyThistle a la pantalla de inicio del teléfono (en el menú de compartir o del navegador: <i>Agregar a la
      pantalla de inicio</i>) y se abre como una app. El teléfono necesita alcanzar MoneyThistle: en tu red de casa, o por Tailscale.</p>` },
    people: { title: "Personas, entornos y compartir", body: `
      <ul>
        <li><b>Personas:</b> cada quien entra con su propio usuario y contraseña. Los administradores agregan accesos y restablecen
          contraseñas.</li>
        <li><b>Correo de bienvenida:</b> con el correo configurado (Configuración › Notificaciones), al agregar a alguien se le puede enviar una bienvenida:
          quién lo agregó, su nombre de usuario, las direcciones para abrir MoneyThistle, qué puede ver y un enlace para elegir su
          propia contraseña (funciona una vez, durante 3 días). <b>Enviar bienvenida</b> en la lista la vuelve a enviar.</li>
        <li><b>Una tarjeta pagada desde otro entorno:</b> en los detalles de una tarjeta, <b>Pagar desde</b> también muestra cuentas
          de otros entornos que son tuyos. El pago se guarda donde sale el dinero (por ejemplo la cuenta corriente de Household),
          conectado solo, y también se ve en Facturas y depósitos y en el Inicio de la tarjeta.</li>
        <li><b>Entornos</b> son grupos de cuentas separados (Personal, Negocio, Suegros…). Solo sus miembros los ven. Los dueños
          agregan miembros como dueño, editor (puede cambiar cosas) o lector (solo mira). Cambia arriba a la derecha: los tuyos
          primero, y uno de otra persona dice de quién es, como "Personal (de Mike)".</li>
        <li><b>Cuentas compartidas:</b> muestra una cuenta también en otro entorno (tu cuenta corriente en el entorno de tu pareja):
          un registro, un saldo, visto en ambos, opcionalmente con sus facturas y depósitos.</li>
        <li><b>Conexiones</b> te dejan mover dinero entre entornos: una transferencia a la cuenta conectada llena el otro lado. Entre
          dos entornos de los que eres propietario no hace falta conexión: ten los dos a la vista.</li>
        <li><b>Mover cuentas:</b> para darles un nuevo hogar a unas cuentas (por ejemplo, de tu entorno Personal a uno del hogar que
          comparten), abre la cuenta, elige <b>Detalles de la cuenta → Mover a otro entorno…</b>, marca todas las cuentas que se van
          juntas y revisa qué pasará antes. Todo se va con ellas: movimientos, elementos programados, categorías y beneficiarios.
          Las transferencias a cuentas que se quedan se vuelven transferencias entre entornos. Un préstamo y su cuenta de depósito en
          garantía se mueven juntos; para mover uno sin el otro, marca <b>Quitar el vínculo del depósito en garantía</b> (el préstamo queda
          sin cuenta de depósito en garantía hasta que elijas una). Primero se hace un respaldo.</li>
      </ul>` },
    backups: { title: "Respaldos", body: `
      <p>MoneyThistle respalda solo: después de cambios y con un horario. Cada respaldo guarda todo: todos los entornos y accesos.</p>
      <ul>
        <li><b>Dónde:</b> una carpeta, y Nextcloud o cualquier servidor WebDAV (usa una <i>contraseña de aplicación</i> de
          Nextcloud). La carpeta de respaldos allí se crea si no existe.</li>
        <li><b>Verificado:</b> después de cada envío la copia se descarga de nuevo y se compara; una copia dañada se elimina.
          <b>Verificar</b> revisa cualquier respaldo cuando lo pidas.</li>
        <li><b>Cifrado:</b> con una contraseña de respaldo, los respaldos no se pueden leer sin ella. Guárdala bien:
          <b>una contraseña perdida no se puede recuperar</b>, ni sus respaldos.</li>
        <li><b>Hasta cuándo:</b> los pocos respaldos más recientes tras cambios, más el último respaldo de cada uno de los últimos
          7 días, 4 semanas y 12 meses. Un día con muchos cambios no saca el respaldo de ayer, así que un error que encuentres
          después todavía se puede deshacer. Las copias de <b>Respaldar ahora</b> se conservan hasta que las elimines. La lista
          dice por qué se guarda cada una.</li>
        <li><b>Restaura</b> cualquier respaldo desde la página Respaldos. Todo vuelve a como estaba entonces (primero se hace una
          copia de seguridad de lo actual). Antes de reemplazar nada, se abre y se comprueba cada archivo del respaldo: un respaldo dañado se rechaza y no cambia nada. Para un movimiento o elemento programado cambiado por error,
          <b>Historial de cambios → Deshacer</b> es más rápido y deja todo lo demás igual.</li>
      </ul>` },
    startover: { title: "Empezar desde un respaldo (computadora o servidor nuevo)", body: `
      <p>La computadora murió, la robaron, o estás pasando MoneyThistle a un servidor. Solo necesitas un respaldo: uno en Nextcloud,
      o un archivo de respaldo (<code>money-…zip</code>, o <code>.zip.enc</code> si está cifrado) y, si está cifrado,
      <b>su contraseña de respaldo</b>.</p>
      <ol>
        <li><b>Instala MoneyThistle</b> en la computadora o servidor nuevo, igual que la primera vez: en una computadora, el
          instalador (o la carpeta de MoneyThistle y <b>Start MoneyThistle</b>); en un servidor, Docker Compose o el script de
          instalación de Unraid. Todavía no crees un acceso.</li>
        <li><b>Ábrelo en el navegador.</b> Una instalación nueva muestra <i>Configurar MoneyThistle</i>. Debajo, abre
          <b>¿Vienes de otra computadora o servidor? Empezar desde un respaldo</b>.</li>
        <li><b>Elige el respaldo:</b> elige el archivo de respaldo y escribe su contraseña, o ingresa la dirección de tu carpeta de
          respaldos en Nextcloud, el usuario y la contraseña de aplicación, elige <b>Mostrar sus respaldos</b>, elige uno (el más
          reciente primero) y restáuralo.</li>
        <li><b>Inicia sesión</b> con tu usuario y contraseña de siempre. Todo regresó: cada entorno, cuenta, movimiento, recibo,
          historial de cambios y acceso.</li>
        <li><b>Revisa Configuración y Respaldos.</b> Estos pertenecen a la computadora, no al respaldo, así que configúralos de
          nuevo: la conexión con Nextcloud si restauraste desde un archivo (desde Nextcloud queda lista), las notificaciones,
          "Otros dispositivos" y cómo inicia MoneyThistle. La contraseña de respaldo que escribiste se conserva para los nuevos
          respaldos.</li>
      </ol>
      <ul>
        <li><b>En un servidor sin navegador a la mano:</b> detén MoneyThistle, luego ejecuta
          <code>python main.py --restore money-….zip.enc</code> en su carpeta (pide la contraseña del respaldo) e inícialo de nuevo. Funciona incluso cuando MoneyThistle ya no puede abrir sus propios archivos: se mueven a una carpeta llamada damaged-… junto a ellos (se guardan, no se borran) y el respaldo se pone en su lugar.</li>
        <li><b>¿Ya está funcionando y configurado?</b> Un administrador usa <b>Respaldos → Restaurar desde un archivo…</b> (o
          <b>Restaurar</b> junto a un respaldo de la lista). Primero se guarda una copia de seguridad de todo como está ahora.</li>
        <li><b>Practica una vez:</b> restaurar en una computadora de repuesto o un contenedor de prueba es la única prueba segura de
          que tus respaldos funcionan. <b>Verificar</b> en la página Respaldos revisa que un respaldo abra sin cambiar nada.</li>
      </ul>` },
    simple: { title: "Simple o Todo", body: `
      <p>Cada persona elige cuánto le muestra MoneyThistle, en <b>Configuración → Apariencia</b>. Los accesos nuevos empiezan en
      <b>Simple</b>.</p>
      <ul>
        <li><b>Simple</b> muestra lo de todos los días. Los extras quedan plegados en <b>Más opciones</b> (o <b>Más campos</b>),
          listos cuando los quieras: el número, la nota y el estado de un movimiento; los impuestos y deducciones separados de un
          recibo de nómina; los datos bancarios, tasas y días de tarjeta de una cuenta; el monto variable, el registro automático y
          el último día del mes de un elemento programado; el horario de los respaldos y otros lugares para guardarlos. Mover
          cuentas entre entornos queda fuera, y la lista de entornos arriba solo aparece si hay más de uno.</li>
        <li><b>Todo</b> abre todo.</li>
        <li>Lo que abres o cierras se recuerda para ti, lugar por lugar: abre una vez los impuestos de un recibo y ahí se quedan abiertos.</li>
        <li>Nunca se oculta nada que afecte si tus números están bien, y una sección plegada dice <b>● con datos</b> cuando algo
          dentro tiene un valor.</li>
      </ul>` },
    notifications: { title: "Notificaciones", body: `
      <p>El resumen diario te recuerda lo que necesita tu atención: lo que no es automático y está por vencer o atrasado, en cada
      entorno al que perteneces y cada cuenta compartida contigo, una vez cada uno. Lo automático (débitos automáticos, depósitos
      directos) no aparece, salvo que marques <i>También lo automático por vencer</i>: ocurre solo.</p>
      <p>Configuración → Notificaciones envía un resumen diario (lo que vence, lo que se registró automáticamente, problemas de
      respaldo) por correo, Pushover, ntfy o Gotify. Cada persona configura el suyo; el correo puede usar la configuración
      compartida que ingresó un administrador, o la propia.</p>
      <p><b>Correo: por qué una contraseña de aplicación.</b> En la configuración de Correo (SMTP), conviene llenar la casilla
      <i>App Password</i> con una contraseña de aplicación: una contraseña aparte que su proveedor de correo crea para un solo programa
      (Gmail, Outlook, iCloud y Yahoo las ofrecen en la configuración de seguridad de la cuenta). Solo sirve para enviar correo, se puede
      retirar por sí sola sin cambiar su contraseña real, y sigue funcionando cuando la cuenta usa el inicio de sesión en dos pasos, que
      rechazaría su contraseña habitual. Una vez guardada no se vuelve a mostrar: deje la casilla vacía para conservarla.</p>
      <p><b>Pushover para la familia:</b> un administrador puede compartir su Pushover: cada teléfono de la familia se agrega como dispositivo
      de la cuenta Pushover del administrador, y los demás eligen <i>Usar el Pushover que compartió un administrador</i> y su propio
      dispositivo (<b>Buscar dispositivos</b> los muestra). No necesitan una cuenta Pushover propia; su propia configuración también funciona.
      Las noticias de un entorno compartido van a sus miembros que las activaron; las del entorno propio de alguien, solo a esa persona.</p>
      <p>Marca más de un dispositivo (un teléfono y una tableta, por ejemplo) para recibir el resumen en cada uno. Si <b>Buscar dispositivos</b> no obtiene la lista, el motivo aparece junto al botón (a menudo un token o una clave mal escritos).</p>
      <p><b>Logo en las notificaciones (opcional).</b> Los mensajes de prueba y el resumen diario llevan el logo de MoneyThistle como imagen adjunta en Pushover y ntfy
      (la imagen viaja con el mensaje; nunca se envía una dirección). El ícono junto a los mensajes en Pushover y Gotify es una imagen de la aplicación que se configura una vez de su lado: <a href="/brand/logo-128.png" download="moneythistle-logo.png">descarga el logo</a>,
      luego en pushover.net abre tu aplicación (Your Applications), edítala y sube la imagen; en tu servidor Gotify, abre Apps y pon la imagen
      de la aplicación. No hace falta nada más, y la letra que Pushover muestra si no funciona igual de bien.</p>` },
    startstop: { title: "Iniciar y detener MoneyThistle", body: `
      <p>MoneyThistle es un pequeño servidor; tu navegador solo lo muestra. <b>Cerrar la pestaña del navegador no lo detiene</b>,
      porque teléfonos y otras computadoras pueden estar usándolo. En una computadora (no Docker), un administrador elige en
      <b>Configuración → Esta computadora</b>:</p>
      <ul>
        <li><b>Menú Inicio:</b> MoneyThistle se coloca ahí la primera vez que inicia: <b>MoneyThistle</b> lo abre en el navegador,
          iniciándolo antes si no está corriendo, y <b>Stop MoneyThistle</b> lo detiene. Se ofrece un ícono en el escritorio al
          instalarlo y en Configuración.</li>
        <li><b>Cuando inicio sesión en esta computadora:</b> se inicia solo en segundo plano cada vez que inicias sesión.</li>
        <li><b>Al encender la computadora, aunque nadie inicie sesión:</b> Windows lo inicia cada vez que se enciende la
          computadora, así que un marcador en tu teléfono siempre funciona mientras la computadora esté encendida; nunca lo inicias
          tú. Elegirlo pide permiso de administrador de Windows una vez, así que elígelo en un navegador en esa computadora. Para
          quitarlo, elige otra opción (sin permiso); MoneyThistle sigue corriendo hasta que lo apagues o reinicies la computadora.
          En Mac o Linux, pega el comando que aparece en una terminal.</li>
        <li><b>⏻ Apagar</b> (arriba en la página, administradores): guarda, hace su respaldo y se detiene. Nadie puede abrirlo hasta
          que se inicie de nuevo desde su ícono (o se reinicie la computadora, si inicia con la computadora).</li>
        <li><b>Docker:</b> el contenedor inicia con el servidor y lo mantiene corriendo; detenlo con <code>docker stop moneythistle</code>.</li>
      </ul>` },
    settings: { title: "Configuración y actualizaciones", body: `
      <ul>
        <li><b>Apariencia:</b> claro u oscuro, color de acento, formato de fecha y tu <b>idioma</b>: inglés, francés (Canadá),
          español (Latinoamérica) o portugués (Brasil). Las fechas y montos siguen el estilo de ese idioma. Las traducciones las
          hizo una IA y aún no las revisa un hablante nativo. Los nombres que escribiste (cuentas, beneficiarios, entornos)
          siempre aparecen tal cual. Las categorías pueden tener un nombre en cada idioma (en los detalles de la categoría,
          en <i>Nombre en otros idiomas</i>); las categorías iniciales ya los traen todos, y una categoría sin él muestra su
          propio nombre.</li>
        <li><b>Monedas:</b> cada cuenta tiene su propia moneda (en sus detalles): las monedas de las Américas y el euro. Una
          transferencia entre dos monedas pide el monto que realmente llegó; no se busca ningún tipo de cambio. En Apariencia,
          <b>Monedas</b> define la principal (totales, presupuesto e informe fiscal están en ella) y tipos de cambio aproximados
          opcionales para las demás: el patrimonio neto y los informes cuentan las otras monedas a esos tipos, marcados como
          aproximados, y dejan fuera una moneda sin tipo de cambio. El informe fiscal se queda en la moneda principal.</li>
        <li><b>Otros dispositivos:</b> una copia que corre en una computadora solo atiende a esa computadora, a menos que permitas
          otros dispositivos de tu red de casa. Las direcciones para abrirlo están al pie de cada página. En una laptop, elige
          <b>Usar esta red como la de casa</b> mientras estás en casa: MoneyThistle recuerda tu router (su dirección física, no
          el nombre de la red) y comparte solo ahí. En cualquier otro lugar (un café, una biblioteca) dice <i>Uso compartido en
          pausa, no estás en la red de tu casa</i> y solo atiende a la laptop; vuelve a compartir solo cuando regresas. Tailscale
          sigue funcionando en todas partes. Si reemplazas tu router, el uso compartido queda en pausa hasta que confirmes el
          nuevo como el de casa. Sin red de casa definida, comparte en cualquier red, como antes. (Alguien que conozca la
          dirección física de tu router podría imitarla a propósito; esto protege contra compartir por accidente.)</li>
        <li><b>Actualizaciones:</b> MoneyThistle le pregunta a GitHub una vez al día si hay una versión nueva (solo se
          envía su número de versión; apágalo en Configuración → Esta computadora). En Windows, <b>Actualizar ahora</b> la
          instala y reinicia, o marca <i>Instalar las versiones nuevas por sí solo</i>. En Unraid, el <i>update ready</i>
          de la pestaña Docker actualiza el contenedor; con Docker Compose, haz pull y vuelve a iniciarlo. Tus datos se quedan.</li>
        <li><b>Dónde están las cosas:</b> los archivos de la app, la carpeta de datos, los respaldos y el registro aparecen en Configuración.</li>
        <li><b>Guardar:</b> una sección con ajustes para cambiar tiene <b>Guardar</b> y <b>Descartar cambios</b> arriba y abajo, en gris hasta que algo cambie
          (mientras tanto el nombre de la sección lleva un punto). Salir con cambios sin guardar pregunta primero. Los botones que actúan de inmediato (Agregar persona, Respaldar ahora, Enviar prueba) funcionan por su cuenta.</li>
              <li><b>Temas:</b> Claro, Oscuro, Como este dispositivo, <b>Alto contraste</b> (negro sobre blanco, bordes en todo, contorno de
          foco bien visible) y un par <b>apto para daltonismo</b>, claro y oscuro (azul y naranja en lugar de rojo y verde; símbolos, palabras y
          patrones siguen iguales).</li>
      </ul>` },
    safety: { title: "Mantenerlo seguro", body: `
      <p><b>Nunca expongas MoneyThistle al internet público</b> (sin reenvío de puertos, sin proxy inverso público).
      Úsalo en tu red de casa o a través de una VPN privada como Tailscale. Tiene inicio de sesión, pero no está hecho ni probado
      para resistir ataques desde internet, y nadie puede garantizar que una copia expuesta públicamente sea segura.</p>
      <p>Usa una contraseña fuerte para cada acceso, guarda respaldos en más de un lugar y cifra los que salen de tu casa.</p>` },
  },
  faq: [
    { q: "¿MoneyThistle se conecta a mi banco?", a: `No. Tú escribes los movimientos, o importas un archivo que descargaste de tu banco (OFX, QFX, QBO, CSV o QIF). Nada va a un banco ni a nadie más.` },
    { q: "¿Por qué algo no aparece en el presupuesto de este mes?", a: `Revisa su fecha: algo registrado para un mes posterior cuenta en ese mes (el presupuesto lista lo registrado por adelantado). Revisa también que su categoría esté en el presupuesto y, en las transferencias, que sean pagos (a una tarjeta o préstamo) y no movimientos entre tus propias cuentas.` },
    { q: "¿Cuál es la diferencia entre una factura y una transferencia?", a: `Una factura es dinero que sale hacia alguien más (naranja −). Una transferencia mueve dinero entre tus propias cuentas (azul ⇄); una transferencia que paga una tarjeta de crédito o un préstamo cuenta como gasto en el presupuesto por elementos programados.` },
    { q: "¿Registro cada compra con tarjeta o solo el estado de cuenta?", a: `Las dos formas sirven. El saldo del estado de cuenta es más rápido: un movimiento al mes. Registrar las compras te da los gastos por categoría al momento. Elige por tarjeta en sus Detalles de la cuenta; ver <a href="#/help/cards">Tarjetas de crédito</a>.` },
    { q: "Un movimiento se registró solo. ¿Por qué?", a: `Es un elemento automático en Facturas y depósitos con "registrarlo por mí" activado. Esos aparecen marcados con ⟳ en el registro. Desactívalo en el elemento si prefieres registrarlo tú.` },
    { q: "¿Cómo corrijo un error en el registro?", a: `Haz clic en el movimiento, elige <b>Editar movimiento</b>, cámbialo y elige <b>Guardar cambios</b>. Para quitarlo, usa el bote de basura mientras lo editas.` },
    { q: "¿Mi pareja y yo podemos compartir cuentas?", a: `Sí. Dale a cada persona su propio acceso (Personas), luego comparte una cuenta con su entorno, o hazla miembro del tuyo. Ver <a href="#/help/people">Personas, entornos y compartir</a>.` },
    { q: "¿Puedo usarlo en mi teléfono?", a: `Sí, en el navegador del teléfono, en tu red de casa o por Tailscale. Agregar rápido (el botón +) está hecho para teléfonos. Ver <a href="#/help/quick">Agregar rápido</a>.` },
    { q: "¿Dónde se guardan mis datos?", a: `En la carpeta de datos indicada en Configuración → Esta computadora: en una computadora, tu propia carpeta de datos de aplicaciones; en Docker o Unraid, la carpeta de datos que mapeaste. Los respaldos van a donde los configuraste en Configuración → Respaldos.` },
    { q: "Olvidé la contraseña de cifrado de los respaldos.", a: `Los respaldos cifrados no se pueden abrir sin ella, a propósito. Tu archivo de dinero no se ve afectado: pon una contraseña nueva en Configuración → Respaldos y haz un respaldo nuevo enseguida.` },
    { q: "¿Cómo restauro un respaldo?", a: `Configuración → Respaldos → elige el respaldo → Restaurar. MoneyThistle primero hace una copia de seguridad de lo que tienes.` },
    { q: "¿Restaurar un respaldo también regresa la versión anterior de MoneyThistle?", a: `No: una restauración trae de vuelta tus datos (cuentas, movimientos, recibos, personas), nunca el programa. El MoneyThistle que tienes sigue funcionando y lee los datos anteriores. Un respaldo hecho por un MoneyThistle <i>más nuevo</i> que el tuyo se rechaza hasta que actualices, para que nada se pierda ni se mezcle.` },
    { q: "¿Es seguro abrir MoneyThistle desde internet?", a: `No: mantenlo en tu red de casa o en Tailscale. Ver <a href="#/help/safety">Mantenerlo seguro</a>.` },
    { q: "Olvidé mi contraseña.", a: `Usa <i>¿Olvidaste tu contraseña?</i> en la página de inicio de sesión, pide ayuda a un administrador, o ve <a href="#/help/signin">Inicio de sesión y contraseñas olvidadas</a> para la forma de volver a entrar que funciona sin correo.` },
    { q: "¿Puedo traer mi historial de Microsoft Money o Quicken?", a: `Sí: cada cuenta, categoría y transacción. Ver <a href="#/help/move-in">Mudarse desde otro programa</a>.` },
    { q: "¿Cómo veo el recorrido otra vez?", a: `Elige <b>Hacer el recorrido</b> arriba en esta página de Ayuda.` },
    { q: "¿Cómo quito los datos de ejemplo, o empiezo de cero?", a: `Mientras uses los datos de ejemplo, una barra arriba en
      cada página ofrece <b>Empezar de cero con mi propio dinero</b> (si ya agregaste o cambiaste algo, también pide el nombre del entorno). Más adelante, un propietario puede empezar un entorno de
      cero en Configuración → Tus datos (escribiendo su nombre para confirmar): se van las cuentas, movimientos, la agenda, el
      presupuesto y los recibos; las personas, inicios de sesión, la configuración de respaldos y los otros entornos se quedan, y
      se guarda una copia de lo que había en la carpeta de datos de MoneyThistle.` },
    { q: "¿Cómo mantengo al día el valor de una inversión?", a: `MoneyThistle no busca valores. Abre la cuenta y elige
      <b>Actualizar valor</b>, y escribe cuánto vale en una fecha según su estado de cuenta o su sitio: ese mismo valor queda anotado para esa
      fecha (una instantánea), fuera de los presupuestos y los informes de gastos. Anotar otra vez la misma fecha lo reemplaza. La cuenta vale
      su último valor por fecha, sin importar el orden en que los escribiste, así que un valor olvidado del mes pasado se puede agregar después
      sin descuadrar nada; el registro muestra cuánto cambió cada valor, calculado al mostrarlo. Un valor es para hoy o antes. Las cuentas de inversión y jubilación lo
      recuerdan cada mes (junto a los estados de las tarjetas); apágalo, o enciéndelo para un bien como una casa, en los detalles de la cuenta.` },
    { q: "¿Por qué no puedo escribir un signo menos en un importe?", a: `Los importes son valores: escribe solo la cifra (a una cifra
      pegada se le quitan los signos y símbolos). La dirección sale de lo que eliges: Retiro o Depósito, una factura o un depósito, hacia
      dónde va una transferencia. Para un estado de tarjeta que muestra un saldo a favor (una devolución mayor que lo que debes), marca
      <b>A mi favor</b>: la tarjeta queda exactamente en ese saldo a favor. Importar un archivo del banco es distinto: los signos del
      archivo se leen tal como el banco los escribió.` },
    { q: "¿En qué zona horaria están las horas?", a: `Las horas (copias de seguridad, el historial de cambios, cuándo se agregó algo)
      se guardan en UTC y se muestran en tu propia zona horaria, con su nombre. Elige la tuya en Configuración → Idioma, dinero y fechas;
      empieza como la elegida para todos aquí (un administrador puede fijarla), o si no la de este MoneyThistle. Las fechas no son horas: lo
      que vence hoy, el mes del presupuesto y los movimientos automáticos siguen el reloj de este MoneyThistle, el mismo para todos.` },
    { q: "¿Cómo muestro mi casa (o mi auto) con su hipoteca (o su préstamo)?", a: `Crea una cuenta de tipo <b>Asset</b> (bien): su
      formulario pregunta <i>¿Qué tipo de bien?</i> (propiedad, vehículo, otro bien físico, financiero o intangible) y su <i>Valor
      actual</i>. Un bien físico guarda una página de referencia (un anuncio, por ejemplo) en vez de un banco; los valores se escriben
      con <b>Actualizar valor</b>. Luego vincúlalo: un bien nuevo pregunta <i>¿Hay un préstamo asociado a este bien?</i> (uno que
      tienes, o creado justo después), y el formulario de un préstamo o línea de crédito pregunta <i>¿Hay un bien vinculado?</i>
      (ninguno, uno que tienes, o uno nuevo creado con él). Varios préstamos pueden estar sobre un bien (una hipoteca y una línea sobre
      el valor de la casa, una refinanciación); un préstamo está sobre un bien como máximo. El bien muestra entonces lo que se debe
      sobre él y su <b>patrimonio</b> (su valor menos eso) en las listas de cuentas. Vincula o desvincula después desde la configuración
      de cualquiera de los dos: desvincular solo quita el vínculo. Los vínculos no cambian ningún total: el patrimonio neto es el mismo.
      Un préstamo y su bien están en el mismo entorno, y el patrimonio se muestra solo en la misma moneda.` },
    { q: "Vendí mi auto (o lo entregué a cuenta): ¿cómo lo registro?", a: `Abre su cuenta y elige <b>Venderlo…</b>. Ingresa la fecha y el precio, y luego di a dónde fue
      el dinero: a una cuenta, a un préstamo o línea de crédito, o a lo que compras. Los montos deben sumar el precio. El valor del auto pasa al precio de venta y luego a cero, su
      cuenta se cierra y la diferencia no cuenta como gasto. Marca <b>Compro algo con él</b> para agregar el nuevo bien y su préstamo en el mismo paso, sumando lo que aún
      debes del préstamo anterior si quieres. Un préstamo que no queda pagado sigue abierto. Para ver o corregir la venta después, elige <b>Abrir la venta</b> en la cuenta del
      auto o en cualquier movimiento que hizo la venta. Ahí también puedes eliminarla:
      se deshace todo lo que hizo la venta, salvo que una cuenta que creó se haya usado desde entonces.` },
    { q: "Compro algo con un préstamo: ¿puede MoneyThistle calcular el préstamo?", a: `Sí. En el formulario de un préstamo nuevo elige <b>Crear un bien
      nuevo ahora…</b>, y en <i>Lo que costó</i> elige <b>Un solo precio total</b> (el bien vale todo eso) o <b>El precio, y cada comisión</b> (el bien vale su
      precio; cada comisión va sola al préstamo y cuenta como gasto en su categoría). Agrega un enganche, y lo que aún debes de un préstamo o línea de crédito
      anterior si el nuevo lo asume: el anterior se cierra en cero y el monto tiene su propia línea en el nuevo. El formulario muestra, línea por línea, con cuánto
      empieza el nuevo préstamo antes de guardar.` },
    { q: "¿Desde cuándo cuenta un préstamo?", a: `Desde la <b>Fecha de inicio</b> de su formulario: el préstamo cuenta en los saldos, el patrimonio neto y el capital del bien desde ese día, que puede ser el día en que lo sacaste, hoy, o una fecha de firma que aún no llega.` },
    { q: "¿Puedo ver qué haría un pago extra a mi préstamo?", a: `Sí. Abre la cuenta del préstamo y elige <b>¿Y si…?</b> en su tarjeta Préstamo, o abre el
      <b>Explorador de pagos extra</b> en Herramientas. Prueba un pago extra al capital una vez, un extra en cada pago, un extra repetido (cada año, por ejemplo), o pagar dos veces
      al mes o cada dos semanas en lugar de mensualmente. Muestra cuándo quedaría pagado y cuántos intereses costaría, junto a
      cómo está ahora. No se guarda nada; pregunta a tu prestamista antes de cambiar cómo pagas. Para calcular un préstamo que
      aún no tienes, como cuánto auto puede comprar un pago mensual, usa la <b>Calculadora de préstamos</b> de Herramientas
      (o la que está debajo de la lista de cuentas en la página Cuentas); <b>Crear este préstamo…</b> empieza uno nuevo a partir de ella.` },
    { q: "¿Qué es la taza de café?", a: `MoneyThistle es gratuito. La pequeña taza arriba y la línea al pie de la página llevan a la
      página de Buy Me a Coffee de su autor, para quien quiera aportar; nunca se espera nada, y no se envía nada allí a menos
      que hagas clic. Para ocultarlas solo para ti, desmárcalas en Configuración → Apariencia → Taza de café; un
      administrador también puede ocultarlas para todos.` },
    { q: "¿Dónde cambio la cuenta que paga una tarjeta de crédito?", a: `En cualquiera de los dos lugares: los <b>Detalles de la cuenta</b>
      de la tarjeta (Pagar desde), o su pago en <b>Facturas y depósitos</b> (ábrelo y cambia la cuenta, el monto o la fecha).
      Cada uno sigue al otro. Un pago que quedó atrás al mover una tarjeta o una cuenta entre entornos lo retoma la tarjeta la
      próxima vez que se guardan sus detalles: nunca hay dos.` },
  ],
  terms: [
    { term: "Cuenta", def: "Donde se guarda o se debe dinero: cuenta corriente, ahorros, tarjeta de crédito, préstamo, inversión." },
    { term: "Registro", def: "La lista de movimientos de una cuenta con su saldo acumulado, como una chequera." },
    { term: "Movimiento", def: "Una línea en un registro: dinero que entra o sale en una fecha." },
    { term: "Beneficiario", def: "A quién le pagaste o quién te pagó." },
    { term: "Categoría", def: "Para qué fue el dinero (Supermercado, Renta) o de dónde vino (Sueldos). Las categorías principales pueden tener subcategorías." },
    { term: "Relacionado con impuestos", def: "Una categoría cuyos movimientos van al informe fiscal de fin de año. Se define en Categorías." },
    { term: "Transferencia (mover)", def: "Dinero que pasa entre dos de tus propias cuentas: un movimiento en cada registro, unidos." },
    { term: "Dividido", def: "Un pago hecho de partes en distintas categorías o cuentas, como un pago de préstamo (capital, intereses, depósito en garantía) o un recibo de nómina." },
    { term: "Conciliado (C)", def: "Tu banco ya procesó el movimiento." },
    { term: "Verificado (R)", def: "El movimiento se cuadró contra un estado de cuenta con Conciliar la cuenta." },
    { term: "Elemento programado", def: "Una factura, depósito, transferencia o pago en Facturas y depósitos que se repite." },
    { term: "Automático ⟳", def: "Un elemento programado que pasa solo; con 'registrarlo por mí', MoneyThistle lo registra en su fecha." },
    { term: "Saldo del estado de cuenta", def: "Lo que el estado de cuenta de una tarjeta dice que debes a la fecha de corte." },
    { term: "Día de corte / de pago", def: "El día en que cierra el estado de cuenta de una tarjeta, y el día en que vence su pago. 31 significa el último día del mes." },
    { term: "Sueldo bruto", def: "Sueldo antes de impuestos y deducciones." },
    { term: "Sueldo neto", def: "Lo que llega a tu cuenta después de impuestos y deducciones." },
    { term: "Deducción antes de impuestos", def: "Se toma del sueldo antes del impuesto sobre la renta, como un 401(k), una HSA por nómina o un seguro médico. Reduce el salario gravable (W-2 casilla 1)." },
    { term: "HSA", def: "Cuenta de ahorro para la salud (EE. UU.): dinero para gastos médicos con ventajas fiscales, hasta un límite anual sumando todas tus HSA." },
    { term: "Entorno", def: "Un grupo separado de cuentas (Personal, Negocio…) que solo ven sus miembros." },
    { term: "Cuenta compartida", def: "Una cuenta que se muestra también en otro entorno: un registro y un saldo vistos en ambos." },
    { term: "Patrimonio neto", def: "Todo lo que tienes menos todo lo que debes." },
    { term: "Pronóstico", def: "Saldos proyectados desde hoy usando tu calendario (Informes → Lo que viene)." },
    { term: "WebDAV", def: "Una forma estándar de guardar archivos en un servidor; Nextcloud la usa. Sirve para los respaldos." },
    { term: "Tailscale", def: "Una red privada entre tus propios dispositivos, para que un teléfono fuera de casa alcance MoneyThistle sin exponerlo a internet." },
  ],
});
