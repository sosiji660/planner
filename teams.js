window.plannerReady.then(() => {
  const $ = (id) => document.getElementById(id);
  const client = window.plannerClient;
  const user = window.plannerUser;
  const screens = ['calendarPicker', 'plannerApp', 'teamApp'];
  const weekdays = ['일', '월', '화', '수', '목', '금', '토'];
  const today = new Date();
  const state = { team: null, members: [], tasks: [], year: today.getFullYear(), month: today.getMonth(), selected: localDate(today), editing: null, loadVersion: 0, noticeVersion: 0, noticeChannel: null };

  function localDate(date) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  }
  function showScreen(id) {
    for (const screen of screens) $(screen).hidden = screen !== id;
    window.scrollTo(0, 0);
  }
  function message(id, value, error = false) {
    $(id).textContent = value;
    $(id).dataset.error = String(error);
  }
  function errorText(error) {
    if (['42P01', 'PGRST202', 'PGRST205'].includes(error?.code)) return '팀 DB 설정이 필요해요. Supabase SQL Editor에서 supabase/teams.sql을 실행해주세요.';
    return error?.message || '요청을 처리하지 못했어요. 다시 시도해주세요.';
  }
  function noticeErrorText(error) {
    if (['42P01', 'PGRST205'].includes(error?.code)) return '팀 공지사항 DB 설정이 필요해요. Supabase SQL Editor에서 supabase/team_notices.sql을 실행해주세요.';
    return errorText(error);
  }
  function el(tag, className, content) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (content !== undefined) node.textContent = content;
    return node;
  }
  async function requireData(query) {
    const { data, error } = await query;
    if (error) throw error;
    return data;
  }
  async function rpc(name, args) { return requireData(client.rpc(name, args)); }

  async function loadTeams() {
    message('pickerMessage', '팀 목록을 불러오는 중…');
    try {
      const memberships = await requireData(client.from('planner_team_members').select('team_id').eq('user_id', user.id));
      const teams = memberships.length
        ? await requireData(client.from('planner_teams').select('id, name, join_code, owner_id').in('id', memberships.map((row) => row.team_id)).order('created_at'))
        : [];
      const choices = $('calendarChoices');
      choices.querySelectorAll('.team-choice').forEach((node) => node.remove());
      for (const team of teams) {
        const card = el('article', 'panel picker-card team-choice');
        card.append(el('span', 'stat-icon', '👥'), el('strong', '', team.name), el('p', '', '팀 과제와 마감일을 함께 관리해요.'));
        const button = el('button', 'primary-btn', '캘린더 열기');
        button.type = 'button';
        button.addEventListener('click', () => openTeam(team));
        card.append(button);
        choices.append(card);
      }
      message('pickerMessage', teams.length ? `참여 중인 팀 ${teams.length}개` : '아직 참여 중인 팀이 없어요. 새 팀을 만들거나 초대 코드로 참여하세요.');
      return teams;
    } catch (error) {
      message('pickerMessage', errorText(error), true);
      return [];
    }
  }

  async function loadTeamData() {
    const team = state.team;
    if (!team) return;
    const version = ++state.loadVersion;
    const start = localDate(new Date(state.year, state.month, 1));
    const end = localDate(new Date(state.year, state.month + 1, 1));
    try {
      const [memberships, tasks] = await Promise.all([
        requireData(client.from('planner_team_members').select('user_id').eq('team_id', team.id)),
        requireData(client.from('planner_team_tasks').select('id, team_id, title, description, due_date, status, assignee_id, created_by').eq('team_id', team.id).gte('due_date', start).lt('due_date', end).order('due_date').order('created_at'))
      ]);
      const profiles = memberships.length
        ? await requireData(client.from('profiles').select('id, display_name, username').in('id', memberships.map((row) => row.user_id)))
        : [];
      if (version !== state.loadVersion || state.team?.id !== team.id) return;
      state.members = profiles;
      state.tasks = tasks;
      renderTeam();
      message('teamMessage', '');
    } catch (error) {
      if (version === state.loadVersion) message('teamMessage', errorText(error), true);
    }
  }

  function noticeStatus(value, error = false) {
    $('teamNoticeStatus').textContent = value;
    $('teamNoticeStatus').dataset.kind = error ? 'error' : 'success';
  }

  function renderTeamNotices(notices) {
    const list = $('teamNoticeList');
    list.replaceChildren();
    if (!notices.length) {
      list.append(el('div', 'empty-state', '아직 팀 공지사항이 없어요. 첫 공지를 올려보세요.'));
      return;
    }
    for (const notice of notices) {
      const card = el('article', 'notice-card');
      const heading = el('div', 'notice-card-head');
      heading.append(el('strong', 'notice-card-author', notice.author_name));
      const time = el('time', 'notice-card-time', new Date(notice.created_at).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' }));
      time.dateTime = notice.created_at;
      heading.append(time);
      if (notice.author_id === user.id) {
        const remove = el('button', 'notice-delete', '삭제');
        remove.type = 'button';
        remove.setAttribute('aria-label', `${notice.author_name}님의 공지 삭제`);
        remove.addEventListener('click', async () => {
          remove.disabled = true;
          try {
            await requireData(client.from('planner_team_notices').delete().eq('id', notice.id).eq('team_id', state.team.id));
            await loadTeamNotices(true);
            noticeStatus('공지를 삭제했어요.');
          } catch (error) {
            remove.disabled = false;
            noticeStatus(noticeErrorText(error), true);
          }
        });
        heading.append(remove);
      }
      card.append(heading, el('p', 'notice-card-body', notice.body));
      list.append(card);
    }
  }

  async function loadTeamNotices(quiet = false) {
    const team = state.team;
    if (!team) return;
    const version = ++state.noticeVersion;
    if (!quiet) noticeStatus('공지사항을 불러오는 중…');
    try {
      const notices = await requireData(client.from('planner_team_notices')
        .select('id, author_id, author_name, body, created_at')
        .eq('team_id', team.id).order('created_at', { ascending: false }).limit(30));
      if (version !== state.noticeVersion || state.team?.id !== team.id) return;
      renderTeamNotices(notices);
      noticeStatus('');
    } catch (error) {
      if (version === state.noticeVersion) noticeStatus(noticeErrorText(error), true);
    }
  }

  function stopNoticeSubscription() {
    state.noticeVersion++;
    if (state.noticeChannel) client.removeChannel(state.noticeChannel);
    state.noticeChannel = null;
  }

  function startNoticeSubscription(teamId) {
    stopNoticeSubscription();
    state.noticeChannel = client.channel(`team-notices:${teamId}`)
      .on('postgres_changes', {
        event: 'INSERT', schema: 'public', table: 'planner_team_notices', filter: `team_id=eq.${teamId}`
      }, () => loadTeamNotices(true)).subscribe();
  }

  function renderTeam() {
    $('teamMonthLabel').textContent = `${state.year}년 ${state.month + 1}월`;
    $('teamDayTitle').textContent = `${Number(state.selected.slice(5, 7))}월 ${Number(state.selected.slice(8))}일 과제`;
    const grid = $('teamCalendarGrid');
    grid.replaceChildren();
    weekdays.forEach((day) => grid.append(el('div', 'calendar-weekday', day)));
    const first = new Date(state.year, state.month, 1);
    const firstDay = new Date(state.year, state.month, 1 - first.getDay());
    const todayKey = localDate(new Date());
    for (let offset = 0; offset < 42; offset++) {
      const date = new Date(firstDay.getFullYear(), firstDay.getMonth(), firstDay.getDate() + offset);
      const key = localDate(date);
      const outside = date.getMonth() !== state.month;
      const cell = el('button', `calendar-day${outside ? ' is-outside' : ''}${key === state.selected ? ' is-selected' : ''}${key === todayKey ? ' is-today' : ''}`);
      cell.type = 'button';
      cell.append(el('span', 'date-number', String(date.getDate())));
      const events = el('span', 'calendar-events');
      const dayTasks = state.tasks.filter((task) => task.due_date === key);
      for (const task of dayTasks.slice(0, 3)) events.append(el('span', `calendar-event${task.status === 'done' ? ' is-done' : ''}`, task.title));
      if (dayTasks.length > 3) events.append(el('span', 'calendar-more', `+${dayTasks.length - 3}개`));
      cell.append(events);
      cell.addEventListener('click', () => {
        state.selected = key;
        $('teamTaskDate').value = key;
        if (outside) { state.year = date.getFullYear(); state.month = date.getMonth(); loadTeamData(); }
        else renderTeam();
      });
      grid.append(cell);
    }
    const list = $('teamDayList');
    list.replaceChildren();
    const dayTasks = state.tasks.filter((task) => task.due_date === state.selected);
    if (!dayTasks.length) list.append(el('p', 'empty-state', '이날 등록된 팀 과제가 없어요.'));
    for (const task of dayTasks) list.append(renderTask(task));
    const select = $('teamTaskAssignee');
    const current = select.value;
    select.replaceChildren(new Option('담당자 없음', ''));
    for (const member of state.members) select.add(new Option(`${member.display_name} (@${member.username})`, member.id));
    select.value = state.editing?.assignee_id ?? current;
    $('teamMembersText').textContent = state.members.map((member) => member.display_name).join(' · ') || '팀원 없음';
  }

  function renderTask(task) {
    const card = el('article', `team-task${task.status === 'done' ? ' is-done' : ''}`);
    card.append(el('strong', '', task.title));
    if (task.description) card.append(el('p', '', task.description));
    const assignee = state.members.find((member) => member.id === task.assignee_id);
    card.append(el('p', '', `담당: ${assignee?.display_name || '미정'} · ${task.status === 'done' ? '완료' : '진행 중'}`));
    const actions = el('div', 'team-task-actions');
    const toggle = el('button', '', task.status === 'done' ? '다시 진행' : '완료');
    const edit = el('button', '', '수정');
    const remove = el('button', '', '삭제');
    for (const button of [toggle, edit, remove]) button.type = 'button';
    toggle.addEventListener('click', async () => {
      try {
        await requireData(client.from('planner_team_tasks').update({ status: task.status === 'done' ? 'todo' : 'done' }).eq('id', task.id).eq('team_id', state.team.id));
        await loadTeamData();
      } catch (error) { message('teamMessage', errorText(error), true); }
    });
    edit.addEventListener('click', () => {
      state.editing = task;
      $('teamTaskTitle').value = task.title;
      $('teamTaskDate').value = task.due_date;
      $('teamTaskAssignee').value = task.assignee_id || '';
      $('teamTaskDescription').value = task.description;
      $('teamFormTitle').textContent = '팀 과제 수정';
      $('teamTaskCancel').hidden = false;
      $('teamTaskTitle').focus();
    });
    remove.addEventListener('click', async () => {
      if (!window.confirm(`‘${task.title}’ 과제를 삭제할까요?`)) return;
      try {
        await requireData(client.from('planner_team_tasks').delete().eq('id', task.id).eq('team_id', state.team.id));
        if (state.editing?.id === task.id) resetForm();
        await loadTeamData();
      } catch (error) { message('teamMessage', errorText(error), true); }
    });
    actions.append(toggle, edit, remove);
    card.append(actions);
    return card;
  }

  function resetForm() {
    state.editing = null;
    $('teamTaskForm').reset();
    $('teamTaskDate').value = state.selected;
    $('teamTaskCancel').hidden = true;
    $('teamFormTitle').textContent = '팀 과제 추가';
  }
  async function openTeam(team) {
    state.team = team;
    state.year = new Date().getFullYear();
    state.month = new Date().getMonth();
    state.selected = localDate(new Date());
    state.members = [];
    state.tasks = [];
    resetForm();
    $('teamTitle').textContent = team.name;
    $('teamSubtitle').textContent = `${user.display_name} · 팀 캘린더`;
    $('teamInviteCode').textContent = team.join_code;
    $('teamExitBtn').textContent = team.owner_id === user.id ? '팀 삭제' : '팀 나가기';
    $('teamNoticeBody').value = '';
    $('teamNoticeList').replaceChildren(el('div', 'empty-state', '팀 공지사항을 불러오는 중이에요.'));
    document.title = `${team.name} | 우리 반 플래너`;
    showScreen('teamApp');
    startNoticeSubscription(team.id);
    message('teamMessage', '팀 일정을 불러오는 중…');
    await Promise.all([loadTeamData(), loadTeamNotices()]);
  }

  $('pickerUserName').textContent = `${user.display_name}님 · @${user.username}`;
  $('pickerClassName').textContent = `${user.class_code.replace('-', '학년 ')}반 캘린더`;
  $('openClassCalendar').addEventListener('click', () => {
    document.title = `${user.class_code.replace('-', '학년 ')}반 플래너 | 삼일고등학교`;
    showScreen('plannerApp');
  });
  $('classBackBtn').addEventListener('click', () => { document.title = '캘린더 선택 | 우리 반 플래너'; showScreen('calendarPicker'); loadTeams(); });
  $('teamBackBtn').addEventListener('click', () => { state.loadVersion++; stopNoticeSubscription(); state.team = null; document.title = '캘린더 선택 | 우리 반 플래너'; showScreen('calendarPicker'); loadTeams(); });
  document.querySelectorAll('[data-planner-logout]').forEach((button) => button.addEventListener('click', () => window.plannerLogout()));
  $('createTeamForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = event.currentTarget.querySelector('[type="submit"]');
    button.disabled = true;
    try {
      const id = await rpc('create_planner_team', { team_name: $('newTeamName').value.trim() });
      $('createTeamForm').reset();
      const teams = await loadTeams();
      const team = teams.find((item) => item.id === id);
      if (team) await openTeam(team);
      else message('pickerMessage', '팀을 만들었지만 목록을 불러오지 못했어요. 새로고침해주세요.', true);
    } catch (error) { message('pickerMessage', errorText(error), true); }
    finally { button.disabled = false; }
  });
  $('joinTeamForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = event.currentTarget.querySelector('[type="submit"]');
    button.disabled = true;
    try {
      const id = await rpc('join_planner_team', { code: $('joinTeamCode').value.trim() });
      $('joinTeamForm').reset();
      const teams = await loadTeams();
      const team = teams.find((item) => item.id === id);
      if (team) await openTeam(team);
      else message('pickerMessage', '팀에 참여했지만 목록을 불러오지 못했어요. 새로고침해주세요.', true);
    } catch (error) { message('pickerMessage', errorText(error), true); }
    finally { button.disabled = false; }
  });
  $('teamTaskForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = $('teamTaskSubmit');
    button.disabled = true;
    try {
      const values = {
        title: $('teamTaskTitle').value.trim(), description: $('teamTaskDescription').value.trim(),
        due_date: $('teamTaskDate').value, assignee_id: $('teamTaskAssignee').value || null
      };
      if (!values.title) throw new Error('과제 이름을 입력해주세요.');
      if (state.editing) await requireData(client.from('planner_team_tasks').update(values).eq('id', state.editing.id).eq('team_id', state.team.id));
      else await requireData(client.from('planner_team_tasks').insert({ ...values, team_id: state.team.id, created_by: user.id }));
      const date = new Date(`${values.due_date}T12:00:00`);
      state.selected = values.due_date;
      state.year = date.getFullYear(); state.month = date.getMonth();
      resetForm();
      await loadTeamData();
      message('teamMessage', '과제가 저장됐어요.');
    } catch (error) { message('teamMessage', errorText(error), true); }
    finally { button.disabled = false; }
  });
  $('teamTaskCancel').addEventListener('click', resetForm);
  $('teamNoticeForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const body = $('teamNoticeBody').value.trim();
    if (!body) { noticeStatus('공지 내용을 입력해주세요.', true); return; }
    const button = event.currentTarget.querySelector('[type="submit"]');
    button.disabled = true;
    try {
      await requireData(client.from('planner_team_notices').insert({ team_id: state.team.id, body }));
      $('teamNoticeBody').value = '';
      await loadTeamNotices(true);
      noticeStatus('공지를 올렸어요.');
    } catch (error) { noticeStatus(noticeErrorText(error), true); }
    finally { button.disabled = false; }
  });
  $('teamNoticeRefresh').addEventListener('click', () => loadTeamNotices());
  $('teamPrevMonth').addEventListener('click', () => { const d = new Date(state.year, state.month - 1, 1); state.year = d.getFullYear(); state.month = d.getMonth(); state.selected = localDate(d); resetForm(); loadTeamData(); });
  $('teamNextMonth').addEventListener('click', () => { const d = new Date(state.year, state.month + 1, 1); state.year = d.getFullYear(); state.month = d.getMonth(); state.selected = localDate(d); resetForm(); loadTeamData(); });
  $('teamThisMonth').addEventListener('click', () => { const d = new Date(); state.year = d.getFullYear(); state.month = d.getMonth(); state.selected = localDate(d); resetForm(); loadTeamData(); });
  $('teamRefreshBtn').addEventListener('click', loadTeamData);
  $('teamExitBtn').addEventListener('click', async () => {
    const team = state.team;
    const owner = team.owner_id === user.id;
    if (!window.confirm(owner ? `‘${team.name}’ 팀과 모든 과제를 삭제할까요?` : `‘${team.name}’ 팀에서 나갈까요?`)) return;
    try {
      await rpc(owner ? 'delete_planner_team' : 'leave_planner_team', { target_team_id: team.id });
      state.loadVersion++; stopNoticeSubscription(); state.team = null;
      showScreen('calendarPicker');
      await loadTeams();
    } catch (error) { message('teamMessage', errorText(error), true); }
  });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && !$('teamApp').hidden) { loadTeamData(); loadTeamNotices(true); } });
  window.setInterval(() => { if (document.visibilityState === 'visible' && !$('teamApp').hidden) { loadTeamData(); loadTeamNotices(true); } }, 15000);
  loadTeams();
});
