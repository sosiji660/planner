(() => {
  window.plannerReady.then(() => {
    const $ = (id) => document.getElementById(id);
    const myId = window.plannerUser.id;
    const requestForm = $('shareRequestForm');
    const requestInput = $('shareUsername');
    const requestStatus = $('shareStatus');
    const incomingList = $('incomingShares');
    const outgoingList = $('outgoingShares');
    const dialog = $('sharedScheduleDialog');
    const viewStatus = $('sharedViewStatus');
    const calendar = $('sharedCalendarGrid');
    const dayDetails = $('sharedDayDetails');
    let requests = [];
    let profiles = new Map();
    let refreshId = 0;
    const view = { recipientId: null, year: 0, month: 0, selectedDate: '', data: null, loadId: 0 };

    function setStatus(element, message, error = false) {
      element.textContent = message;
      element.dataset.kind = error ? 'error' : '';
    }

    function shareError(error) {
      if (error?.code === 'PGRST205' || error?.code === 'PGRST202') {
        return '일정 공유 데이터베이스가 아직 준비되지 않았어요. 관리자에게 알려주세요.';
      }
      return error?.message || '일정 공유 요청을 처리하지 못했어요.';
    }

    function emptyState(message) {
      const element = document.createElement('div');
      element.className = 'empty-state';
      element.textContent = message;
      return element;
    }

    function actionButton(label, action, requestId) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.shareAction = action;
      button.dataset.requestId = requestId;
      button.textContent = label;
      return button;
    }

    function shareCard(request, incoming) {
      const person = profiles.get(incoming ? request.requester_id : request.recipient_id);
      const card = document.createElement('article');
      card.className = 'share-card';
      const header = document.createElement('div');
      header.className = 'share-card-head';
      const name = document.createElement('strong');
      name.className = 'share-card-name';
      name.textContent = person ? `${person.display_name} (@${person.username})` : '사용자 정보 없음';
      const status = document.createElement('span');
      status.className = `share-pill${request.status === 'approved' ? ' is-approved' : ''}`;
      status.textContent = ({ pending: '승인 대기', approved: '공유 중', rejected: '거절됨', revoked: '공유 종료' })[request.status] || request.status;
      header.append(name, status);
      const meta = document.createElement('p');
      meta.className = 'share-card-meta';
      meta.textContent = person ? `${person.class_code}반` : '';
      const actions = document.createElement('div');
      actions.className = 'share-buttons';
      if (incoming && request.status === 'pending') {
        actions.append(actionButton('승인', 'approve', request.id), actionButton('거절', 'reject', request.id));
      } else if (incoming && request.status === 'approved') {
        actions.append(actionButton('공유 중단', 'revoke', request.id));
      } else if (!incoming && request.status === 'approved') {
        actions.append(actionButton('일정 보기', 'view', request.id), actionButton('보기 중단', 'cancel', request.id));
      } else if (!incoming && request.status === 'pending') {
        actions.append(actionButton('요청 취소', 'cancel', request.id));
      } else if (!incoming && person) {
        actions.append(actionButton('다시 요청', 'retry', request.id));
      }
      card.append(header, meta);
      if (actions.childElementCount) card.append(actions);
      return card;
    }

    function renderRequests() {
      const incoming = requests.filter((request) => request.recipient_id === myId && ['pending', 'approved'].includes(request.status));
      const outgoing = requests.filter((request) => request.requester_id === myId);
      incomingList.replaceChildren(...(incoming.length ? incoming.map((request) => shareCard(request, true)) : [emptyState('받은 요청이 없어요.') ]));
      outgoingList.replaceChildren(...(outgoing.length ? outgoing.map((request) => shareCard(request, false)) : [emptyState('보낸 요청이 없어요.') ]));
    }

    async function refreshRequests(quiet = false) {
      const current = ++refreshId;
      if (!quiet) setStatus(requestStatus, '공유 요청을 불러오는 중이에요.');
      try {
        const result = await window.plannerSync.listShares();
        if (current !== refreshId) return;
        requests = result.requests;
        profiles = new Map(result.profiles.map((profile) => [profile.id, profile]));
        renderRequests();
        if (view.recipientId && !requests.some((request) => request.requester_id === myId && request.recipient_id === view.recipientId && request.status === 'approved')) {
          dialog.close();
          setStatus(requestStatus, '상대의 일정 공유가 종료됐어요.');
        } else if (!quiet || requestStatus.dataset.kind === 'error') {
          setStatus(requestStatus, '');
        }
      } catch (error) {
        if (current === refreshId) setStatus(requestStatus, shareError(error), true);
      }
    }

    requestForm.addEventListener('invalid', () => setStatus(requestStatus, '아이디를 4~20자로 입력해주세요.', true), true);
    requestForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const username = requestInput.value.trim().toLowerCase();
      const button = requestForm.querySelector('button[type="submit"]');
      button.disabled = true;
      setStatus(requestStatus, '공유 요청을 보내는 중이에요.');
      try {
        await window.plannerSync.requestShare(username);
        requestInput.value = '';
        setStatus(requestStatus, '공유 요청을 보냈어요. 상대가 승인하면 일정을 볼 수 있어요.');
        await refreshRequests(true);
      } catch (error) {
        setStatus(requestStatus, shareError(error), true);
      } finally {
        button.disabled = false;
      }
    });

    async function handleRequestAction(event) {
      const button = event.target.closest('button[data-share-action]');
      if (!button) return;
      const request = requests.find((item) => item.id === button.dataset.requestId);
      if (!request) return;
      const action = button.dataset.shareAction;
      if (action === 'view') { await openSharedSchedule(request); return; }
      button.disabled = true;
      setStatus(requestStatus, '공유 요청을 처리하는 중이에요.');
      try {
        if (action === 'approve') await window.plannerSync.respondShare(request.id, 'approved');
        if (action === 'reject') await window.plannerSync.respondShare(request.id, 'rejected');
        if (action === 'revoke') await window.plannerSync.respondShare(request.id, 'revoked');
        if (action === 'cancel') await window.plannerSync.cancelShare(request.id);
        if (action === 'retry') {
          const person = profiles.get(request.recipient_id);
          if (!person) throw new Error('상대의 아이디를 찾지 못했어요.');
          await window.plannerSync.requestShare(person.username);
        }
        setStatus(requestStatus, ({ approve: '일정 공유를 승인했어요.', reject: '요청을 거절했어요.', revoke: '일정 공유를 중단했어요.', cancel: '요청을 취소했어요.', retry: '공유 요청을 다시 보냈어요.' })[action]);
        await refreshRequests(true);
      } catch (error) {
        button.disabled = false;
        setStatus(requestStatus, shareError(error), true);
      }
    }
    incomingList.addEventListener('click', handleRequestAction);
    outgoingList.addEventListener('click', handleRequestAction);
    $('refreshShares').addEventListener('click', () => refreshRequests());

    const dateKey = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    const dateForKey = (key) => {
      const [year, month, day] = key.split('-').map(Number);
      return new Date(year, month - 1, day);
    };

    function renderSharedCalendar() {
      const fragment = document.createDocumentFragment();
      for (const label of ['일', '월', '화', '수', '목', '금', '토']) {
        const header = document.createElement('div');
        header.className = 'calendar-weekday';
        header.textContent = label;
        fragment.append(header);
      }
      const offset = new Date(view.year, view.month, 1).getDay();
      for (let index = 0; index < 42; index++) {
        const date = new Date(view.year, view.month, 1 - offset + index);
        const key = dateKey(date);
        const outside = date.getMonth() !== view.month;
        const count = view.data.assessments.filter((item) => item.event_date === key).length
          + view.data.exams.filter((item) => item.event_date === key).length;
        const button = document.createElement('button');
        button.type = 'button';
        button.className = `calendar-day${outside ? ' is-outside' : ''}${key === view.selectedDate ? ' is-selected' : ''}`;
        button.disabled = outside;
        button.dataset.date = key;
        button.setAttribute('aria-label', `${date.toLocaleDateString('ko-KR', { month: 'long', day: 'numeric' })}, 일정 ${count}개`);
        const number = document.createElement('span');
        number.className = 'date-number';
        number.textContent = String(date.getDate());
        button.append(number);
        if (!outside && count) {
          const chip = document.createElement('span');
          chip.className = 'calendar-event';
          chip.textContent = `일정 ${count}개`;
          button.append(chip);
        }
        fragment.append(button);
      }
      calendar.replaceChildren(fragment);
    }

    function detailItem(title, description = '') {
      const item = document.createElement('div');
      item.className = 'shared-detail-item';
      const heading = document.createElement('strong');
      heading.textContent = title;
      item.append(heading);
      if (description) {
        const details = document.createElement('span');
        details.textContent = description;
        item.append(details);
      }
      return item;
    }

    function renderSharedDay() {
      const date = dateForKey(view.selectedDate);
      const heading = document.createElement('h3');
      heading.className = 'shared-day-heading';
      heading.textContent = date.toLocaleDateString('ko-KR', { month: 'long', day: 'numeric', weekday: 'long' });
      const columns = document.createElement('div');
      columns.className = 'shared-day-columns';
      const lessonsSection = document.createElement('section');
      const lessonsTitle = document.createElement('h4');
      lessonsTitle.textContent = '반 시간표';
      const lessonsList = document.createElement('div');
      lessonsList.className = 'shared-detail-list';
      const weekday = (date.getDay() + 6) % 7;
      const lessons = view.data.lessons.filter((row) => row.weekday === weekday).sort((a, b) => a.period - b.period);
      lessonsList.replaceChildren(...(lessons.length
        ? lessons.map((row) => detailItem(`${row.period}교시 · ${row.subject}`))
        : [emptyState('이 날짜에 등록된 수업이 없어요.')]));
      lessonsSection.append(lessonsTitle, lessonsList);

      const eventsSection = document.createElement('section');
      const eventsTitle = document.createElement('h4');
      eventsTitle.textContent = '수행평가 · 시험';
      const eventsList = document.createElement('div');
      eventsList.className = 'shared-detail-list';
      const assessments = view.data.assessments.filter((row) => row.event_date === view.selectedDate)
        .map((row) => detailItem(`수행평가 · ${row.payload?.name || '이름 없음'}`, [row.period ? `${row.period}교시` : '', row.payload?.subject || '', row.payload?.note || ''].filter(Boolean).join(' · ')));
      const exams = view.data.exams.filter((row) => row.event_date === view.selectedDate)
        .map((row) => detailItem(`시험 · ${row.payload?.name || '이름 없음'}`, [row.payload?.time || '', row.payload?.place || '', row.payload?.note || ''].filter(Boolean).join(' · ')));
      eventsList.replaceChildren(...(assessments.length + exams.length ? [...assessments, ...exams] : [emptyState('이 날짜에 등록된 일정이 없어요.')]));
      eventsSection.append(eventsTitle, eventsList);
      columns.append(lessonsSection, eventsSection);
      dayDetails.replaceChildren(heading, columns);
    }

    async function loadSharedMonth() {
      const current = ++view.loadId;
      setStatus(viewStatus, '공유받은 일정을 불러오는 중이에요.');
      try {
        const data = await window.plannerSync.getSharedMonth(view.recipientId, view.year, view.month);
        if (current !== view.loadId || !dialog.open) return;
        view.data = data;
        $('sharedDialogTitle').textContent = `${data.profile.display_name}님의 일정표`;
        $('sharedDialogSubtitle').textContent = `${data.profile.class_code}반 · 보기 전용`;
        $('sharedMonthLabel').textContent = `${view.year}년 ${view.month + 1}월`;
        renderSharedCalendar();
        renderSharedDay();
        setStatus(viewStatus, '');
      } catch (error) {
        if (current === view.loadId) setStatus(viewStatus, shareError(error), true);
      }
    }

    async function openSharedSchedule(request) {
      if (request.status !== 'approved') return;
      const now = new Date();
      view.recipientId = request.recipient_id;
      view.year = now.getFullYear();
      view.month = now.getMonth();
      view.selectedDate = dateKey(now);
      view.data = null;
      calendar.replaceChildren();
      dayDetails.replaceChildren();
      dialog.showModal();
      await loadSharedMonth();
    }
    calendar.addEventListener('click', (event) => {
      const button = event.target.closest('button[data-date]');
      if (!button || button.disabled || !view.data) return;
      view.selectedDate = button.dataset.date;
      renderSharedCalendar();
      renderSharedDay();
    });
    function changeMonth(delta) {
      if (!view.recipientId) return;
      const first = new Date(view.year, view.month + delta, 1);
      view.year = first.getFullYear();
      view.month = first.getMonth();
      view.selectedDate = dateKey(first);
      calendar.replaceChildren();
      dayDetails.replaceChildren();
      loadSharedMonth();
    }
    $('sharedPrevMonth').addEventListener('click', () => changeMonth(-1));
    $('sharedNextMonth').addEventListener('click', () => changeMonth(1));
    dialog.addEventListener('close', () => { view.recipientId = null; view.data = null; view.loadId++; });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') refreshRequests(true);
    });
    window.setInterval(() => {
      if (document.visibilityState === 'visible') refreshRequests(true);
    }, 15000);
    refreshRequests();
  });
})();
