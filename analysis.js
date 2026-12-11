(function (root) {
  'use strict';

  function parseCSV(source, required) {
    const text = source.replace(/^\uFEFF/, '');
    const separator = text.split(/\r?\n/, 1)[0].includes(';') ? ';' : ',';
    const rows = [];
    let row = [];
    let field = '';
    let quoted = false;
    for (let i = 0; i <= text.length; i++) {
      const char = text[i];
      if (char === '"' && (quoted || field === '')) {
        if (quoted && text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = !quoted;
        }
      } else if (!quoted && (char === separator || char === '\n' || char === '\r' || char === undefined)) {
        row.push(field.trim());
        field = '';
        if (char !== separator) {
          if (row.some(Boolean)) rows.push(row);
          row = [];
          if (char === '\r' && text[i + 1] === '\n') i++;
        }
      } else if (char !== undefined) {
        field += char;
      }
    }
    if (quoted) throw new Error('В CSV есть незакрытая кавычка.');
    const headers = rows.shift() || [];
    const missing = required.filter(key => !headers.includes(key));
    if (missing.length) throw new Error('Отсутствуют столбцы: ' + missing.join(', '));
    if (new Set(headers).size !== headers.length) throw new Error('В CSV повторяются названия столбцов.');
    const ids = new Set();
    return rows.map((values, index) => {
      const line = index + 2;
      if (values.length !== headers.length) throw new Error('Неверное количество полей в записи ' + line);
      const item = Object.fromEntries(headers.map((key, i) => [key, values[i]]));
      if (required.some(key => !item[key])) throw new Error('Пустое обязательное поле в записи ' + line);
      const id = item[required[0]];
      if (ids.has(id)) throw new Error('Повторяющийся ID: ' + id);
      ids.add(id);
      return item;
    });
  }

  const topics = [
    ['Конфликт расписания', 'D03', /расписани|две пары|две группы|другой группой|перенос.*аудитори/],
    ['Презентационное оборудование', 'D12', /проектор|презентационн|hdmi/],
    ['Доступ к сети', 'D12', /интернет|wi[ -]?fi|вайфай|сеть|сет[ьи]|подключен.*сети/],
    ['Электронные сервисы', 'D11', /ucomplex|электронн.*(форм|кабинет)|эиос/],
    ['Справки и документы', 'D04', /справк|академическ.*отпуск|восстановлен|заявлени.*перевод/],
    ['Стипендии и выплаты', 'D05', /стипенди|материальн.*помощ|социальн.*выплат/],
    ['Библиотека', 'D07', /библиотек|эбс|читальн.*зал/],
    ['Научные мероприятия', 'D08', /конференци|тезис|научн.*семинар/],
    ['Очередь в столовой', 'D09', /очеред|скопил|дождались обеда|у кассы.*людей/],
    ['Столовая', 'D09', /столов|пищеблок|меню|обед|блюд/],
    ['Общежитие', 'D06', /общежити/],
    ['Ремонт и эксплуатация', 'D02', /треснул|трещин|ступеньк|двер|окн[оае]|батаре|отоплен|ламп|освещен|протечк|кран|скользк/]
  ];

  function groupingScore(a, b) {
    if (a.building && b.building && a.building !== b.building) return 0;
    if (a.room && b.room && a.room !== b.room) return 0;
    if (a.day && b.day && a.day !== b.day) return 0;
    let similarity = 0;
    for (let i = 0; i < a.vector.length; i++) similarity += a.vector[i] * b.vector[i];
    const sameBuilding = a.building && a.building === b.building;
    const sameRoom = a.room && a.room === b.room;
    const sameDay = a.day && a.day === b.day;
    const threshold = sameDay && sameBuilding && sameRoom ? 0.85
      : sameDay && (sameBuilding || sameRoom) ? 0.88 : 0.925;
    return similarity >= threshold ? similarity : 0;
  }

  function analyze(appeals, departments, embeddings) {
    const directory = new Map(departments.map(item => [item.department_id, item]));
    const groups = [];
    const ordered = [...appeals].sort((a, b) => a.created_at.localeCompare(b.created_at));
    for (const appeal of ordered) {
      const text = appeal.text.toLowerCase().replace(/ё/g, 'е');
      const [theme, route] = topics.find(([, , pattern]) => pattern.test(text)) || ['Тема требует уточнения', ''];
      const item = {
        ...appeal, theme, route, vector: embeddings.get(appeal.appeal_id),
        day: /^\d{4}-\d{2}-\d{2}/.exec(appeal.created_at)?.[0] || '',
        building: appeal.building || '', room: appeal.room || ''
      };
      let best;
      let bestScore = 0;
      for (const group of groups) {
        let score = Infinity;
        for (const member of group.items) {
          score = Math.min(score, groupingScore(item, member));
          if (!score) break;
        }
        if (score > bestScore) {
          best = group;
          bestScore = score;
        }
      }
      if (best) best.items.push(item);
      else groups.push({ id: appeal.appeal_id, items: [item] });
    }
    return groups.sort((a, b) => b.items.length - a.items.length).map(group => {
      const { items, id } = group;
      const topicsByCount = new Map();
      for (const item of items) {
        if (item.route) topicsByCount.set(item.theme, (topicsByCount.get(item.theme) || 0) + 1);
      }
      const ranked = [...topicsByCount].sort((a, b) => b[1] - a[1]);
      const label = items.find(item => item.theme === ranked[0]?.[0]) || items[0];
      const routes = new Set(items.map(item => item.route).filter(Boolean));
      return {
        id,
        theme: label.theme,
        department: (routes.size === 1 && directory.get(label.route)?.department_name) || 'Требует уточнения',
        place: [...new Set(items.map(item => [item.building, item.room].filter(Boolean).join(', ')).filter(Boolean))].join(' · '),
        explanation: items.length > 1
          ? 'Модель нашла сходство по смыслу. Известные даты и места не противоречат друг другу. Общую причину нужно проверить.'
          : 'Других обращений с достаточным сходством не найдено.',
        appeals: items.map(({ vector, day, theme, route, ...item }) => item)
      };
    });
  }

  const api = { parseCSV, analyze, topics };
  if (typeof module !== 'undefined') module.exports = api;
  else root.UniPulse = api;
})(globalThis);

