(function () {
    const TEAM_KEY = 'frc5940';
    const TEAM_NUM = 5940;
    const TBA_BASE = 'https://www.thebluealliance.com/api/v3';
    const STATBOTICS_BASE = 'https://api.statbotics.io/v3';
    // TBA read key. A static site can't hide it, and it can only read public match data.
    // If it ever gets abused, make a new one at thebluealliance.com/account and paste it here.
    const API_KEY = 'AXJEgHS1gv8SBtnQFAZinhvUwgqf9m9gdJZBhwdgNrsumbq2kWrW3YLxwxYIyR5W';
    const REFRESH_ACTIVE = 30000;
    const REFRESH_IDLE = 300000;

    const COMP_LEVELS = { qm: 'Quals', qf: 'Quarters', sf: 'Semis', f: 'Finals' };
    const COMP_ORDER = { qm: 0, qf: 1, sf: 2, f: 3 };

    const THIS_YEAR = new Date().getFullYear();
    let currentYear = THIS_YEAR;
    let seasonEvents = [];
    let currentEventKey = null;
    let currentEventDetails = null;
    let currentMatches = [];
    let predictions = {};
    let countdownInterval = null;
    let refreshTimer = null;
    let scheduledNotifications = [];
    const NOTIFY_PREF_KEY = 'frc5940-notify-enabled';
    const NOTIFY_LEAD_MS = 5 * 60 * 1000;
    const MATCH_DURATION_MS = 8 * 60 * 1000;

    // --- TBA API ---
    async function tbaFetch(endpoint) {
        var res = await fetch(TBA_BASE + endpoint, {
            headers: { 'X-TBA-Auth-Key': API_KEY }
        });
        if (!res.ok) {
            throw new Error(res.status === 401 ? 'Invalid API key' : 'API error ' + res.status);
        }
        return res.json();
    }

    function fetchEvents(year) { return tbaFetch('/team/' + TEAM_KEY + '/events/' + year); }
    function fetchMatches(eventKey) { return tbaFetch('/team/' + TEAM_KEY + '/event/' + eventKey + '/matches'); }
    function fetchTeamStatus(eventKey) { return tbaFetch('/team/' + TEAM_KEY + '/event/' + eventKey + '/status'); }
    function fetchRankings(eventKey) { return tbaFetch('/event/' + eventKey + '/rankings'); }
    function fetchEventDetails(eventKey) { return tbaFetch('/event/' + eventKey); }

    // --- Statbotics API ---
    async function fetchStatboticsMatches(eventKey) {
        try {
            var res = await fetch(STATBOTICS_BASE + '/matches?event=' + eventKey);
            if (!res.ok) return [];
            return await res.json();
        } catch (e) {
            return [];
        }
    }

    function buildPredictionMap(statMatches) {
        predictions = {};
        if (!Array.isArray(statMatches)) return;
        statMatches.forEach(function (m) {
            var key = m.key || m.match;
            if (!key) return;
            predictions[key] = {
                redWinProb: m.pred ? (m.pred.red_win_prob != null ? m.pred.red_win_prob : null) : null,
                redScore: m.pred ? m.pred.red_score : null,
                blueScore: m.pred ? m.pred.blue_score : null
            };
        });
    }

    function getOurWinProb(matchKey) {
        var pred = predictions[matchKey];
        if (!pred || pred.redWinProb == null) return null;
        // Figure out which alliance we're on from the stored match data
        return pred;
    }

    // --- Helpers ---
    function getTeamAlliance(match) {
        if (match.alliances.red.team_keys.includes(TEAM_KEY)) return 'red';
        if (match.alliances.blue.team_keys.includes(TEAM_KEY)) return 'blue';
        return null;
    }

    function matchTime(match) {
        return (match.predicted_time || match.time || 0) * 1000;
    }

    function sortMatches(matches) {
        return matches.slice().sort(function (a, b) {
            var oa = COMP_ORDER[a.comp_level] || 0;
            var ob = COMP_ORDER[b.comp_level] || 0;
            if (oa !== ob) return oa - ob;
            if (a.set_number !== b.set_number) return a.set_number - b.set_number;
            return a.match_number - b.match_number;
        });
    }

    function formatMatchName(match) {
        var level = COMP_LEVELS[match.comp_level] || match.comp_level;
        if (match.comp_level === 'qm') return level + ' ' + match.match_number;
        return level + ' ' + match.set_number + '-' + match.match_number;
    }

    function formatTime(ts) {
        if (!ts) return '';
        var d = new Date(ts * 1000);
        return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    }

    // Data from TBA goes into innerHTML, so every value from it is escaped first.
    function teamDisplay(key) {
        return escHtml(String(key).replace('frc', ''));
    }

    function isEventToday(eventDetails) {
        if (!eventDetails) return false;
        var today = new Date().toISOString().split('T')[0];
        return eventDetails.start_date <= today && eventDetails.end_date >= today;
    }

    function formatEventDate(dateStr) {
        var d = new Date(dateStr + 'T12:00:00');
        return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
    }

    function findCurrentOrNextEvent(events) {
        var now = new Date();
        var today = now.toISOString().split('T')[0];
        var active = events.filter(function (e) { return e.start_date <= today && e.end_date >= today; });
        if (active.length) return active[0];
        var upcoming = events.filter(function (e) { return e.start_date > today; })
            .sort(function (a, b) { return a.start_date.localeCompare(b.start_date); });
        if (upcoming.length) return upcoming[0];
        var past = events.filter(function (e) { return e.end_date < today; })
            .sort(function (a, b) { return b.end_date.localeCompare(a.end_date); });
        return past.length ? past[0] : null;
    }

    // --- Rendering ---
    function showLoading(show) {
        document.getElementById('frc-loading').style.display = show ? '' : 'none';
    }

    function showError(msg) {
        var el = document.getElementById('frc-error');
        if (msg) {
            el.textContent = msg;
            el.style.display = '';
        } else {
            el.style.display = 'none';
        }
    }

    function showDashboard() {
        document.getElementById('frc-dashboard').style.display = '';
    }

    function updateTimestamp() {
        document.getElementById('frc-last-updated').textContent =
            'Updated ' + new Date().toLocaleTimeString();
    }

    function renderYearSelector() {
        var sel = document.getElementById('frc-year');
        sel.innerHTML = '';
        // Next year's season shows up as soon as TBA lists our events for it.
        for (var y = THIS_YEAR + 1; y >= 2020; y--) {
            var opt = document.createElement('option');
            opt.value = y;
            opt.textContent = y + ' Season';
            sel.appendChild(opt);
        }
        sel.value = currentYear;
    }

    function renderEventSelector(events) {
        var sel = document.getElementById('frc-event');
        sel.innerHTML = '<option value="">Select event...</option>';
        events.sort(function (a, b) { return a.start_date.localeCompare(b.start_date); });
        events.forEach(function (ev) {
            var opt = document.createElement('option');
            opt.value = ev.key;
            opt.textContent = ev.name + ' (' + ev.start_date.slice(5) + ')';
            sel.appendChild(opt);
        });
        if (currentEventKey) sel.value = currentEventKey;
    }

    function renderCountdown(matches) {
        var card = document.getElementById('frc-countdown');
        var now = Date.now();
        var upcoming = matches.filter(function (m) {
            return !m.actual_time && matchTime(m) > now;
        });
        upcoming.sort(function (a, b) { return matchTime(a) - matchTime(b); });

        if (!upcoming.length) {
            card.style.display = 'none';
            clearInterval(countdownInterval);
            return;
        }

        var next = upcoming[0];
        var alliance = getTeamAlliance(next);
        document.getElementById('countdown-match').textContent = formatMatchName(next);
        var allianceEl = document.getElementById('countdown-alliance');
        allianceEl.textContent = alliance ? (alliance.charAt(0).toUpperCase() + alliance.slice(1) + ' Alliance') : '';
        allianceEl.className = 'countdown-alliance alliance-' + (alliance || '');

        // Show prediction on countdown
        var predEl = document.getElementById('countdown-prediction');
        var pred = predictions[next.key];
        if (pred && pred.redWinProb != null && alliance) {
            var ourProb = alliance === 'red' ? pred.redWinProb : (1 - pred.redWinProb);
            var pct = Math.round(ourProb * 100);
            predEl.textContent = pct + '% win chance';
            predEl.className = 'countdown-prediction ' + (pct >= 50 ? 'pred-favor' : 'pred-against');
        } else {
            predEl.textContent = '';
        }

        card.style.display = '';

        clearInterval(countdownInterval);
        function tick() {
            var diff = matchTime(next) - Date.now();
            if (diff <= 0) {
                document.getElementById('countdown-timer').textContent = 'Starting now!';
                card.classList.add('urgent');
                clearInterval(countdownInterval);
                return;
            }
            var h = Math.floor(diff / 3600000);
            var m = Math.floor((diff % 3600000) / 60000);
            var s = Math.floor((diff % 60000) / 1000);
            var parts = [];
            if (h > 0) parts.push(h + 'h');
            parts.push(m + 'm');
            parts.push(s + 's');
            document.getElementById('countdown-timer').textContent = parts.join(' ');
            card.classList.toggle('urgent', diff < 300000);
        }
        tick();
        countdownInterval = setInterval(tick, 1000);
    }

    function renderStream(eventDetails) {
        var container = document.getElementById('frc-stream-embed');
        currentEventDetails = eventDetails;
        var tbaLink = 'https://www.thebluealliance.com/event/' + encodeURIComponent(currentEventKey || '');

        // Check if event is happening today
        if (!isEventToday(eventDetails)) {
            var dateInfo = '';
            if (eventDetails) {
                var today = new Date().toISOString().split('T')[0];
                if (today < eventDetails.start_date) {
                    dateInfo = '<span class="stream-date-info">Event starts ' + formatEventDate(eventDetails.start_date) + '</span>';
                } else {
                    dateInfo = '<span class="stream-date-info">Event ended ' + formatEventDate(eventDetails.end_date) + '</span>';
                }
            }
            container.innerHTML = '<div class="frc-stream-placeholder">' +
                '<span>Stream not active today</span>' +
                dateInfo +
                '<a href="' + tbaLink + '" target="_blank" rel="noopener">View on The Blue Alliance</a>' +
                '</div>';
            return;
        }

        // Event is today — try to embed the webcast
        if (!eventDetails.webcasts || !eventDetails.webcasts.length) {
            container.innerHTML = '<div class="frc-stream-placeholder"><span>No stream link available yet</span><a href="' + tbaLink + '" target="_blank" rel="noopener">View on The Blue Alliance</a></div>';
            return;
        }

        var wc = eventDetails.webcasts[0];
        var src = '';
        if (wc.type === 'twitch') {
            src = 'https://player.twitch.tv/?channel=' + encodeURIComponent(wc.channel) + '&parent=vortex1.dev&parent=localhost';
        } else if (wc.type === 'youtube') {
            src = 'https://www.youtube.com/embed/' + encodeURIComponent(wc.channel);
        } else if (wc.type === 'iframe' && /^https:\/\//.test(wc.channel || '')) {
            src = wc.channel;
        }
        if (src) {
            container.innerHTML = '<iframe src="' + escHtml(src) + '" allowfullscreen frameborder="0" referrerpolicy="strict-origin-when-cross-origin"></iframe>';
        } else {
            container.innerHTML = '<div class="frc-stream-placeholder"><span>Unsupported stream type</span><a href="' + tbaLink + '" target="_blank" rel="noopener">Watch on The Blue Alliance</a></div>';
        }
    }

    function renderTeamStatus(status) {
        var rankEl = document.getElementById('stat-rank');
        var recordEl = document.getElementById('stat-record');
        var rpEl = document.getElementById('stat-rp');
        var playoffEl = document.getElementById('frc-playoff-status');

        if (!status || !status.qual) {
            rankEl.textContent = '--';
            recordEl.textContent = '--';
            rpEl.textContent = '--';
            playoffEl.textContent = '';
            return;
        }

        var qual = status.qual;
        if (qual.ranking && qual.ranking.rank) {
            rankEl.textContent = '#' + qual.ranking.rank;
        }
        if (qual.ranking && qual.ranking.record) {
            var r = qual.ranking.record;
            recordEl.textContent = r.wins + '-' + r.losses + '-' + r.ties;
        }
        if (qual.ranking && qual.ranking.sort_orders && qual.ranking.sort_orders.length) {
            rpEl.textContent = qual.ranking.sort_orders[0].toFixed(1);
        }

        if (status.alliance) {
            var txt = 'Alliance ' + status.alliance.name;
            if (status.playoff && status.playoff.status) {
                txt += ' | ' + status.playoff.status;
            }
            playoffEl.textContent = txt;
        } else {
            playoffEl.textContent = status.overall_status_str ? stripHtml(status.overall_status_str) : '';
        }
    }

    function stripHtml(html) {
        // DOMParser never runs scripts or event handlers, unlike innerHTML on a loose element.
        var doc = new DOMParser().parseFromString(String(html), 'text/html');
        return doc.body.textContent || '';
    }

    function renderRankings(rankings) {
        var body = document.getElementById('frc-rankings-body');
        if (!rankings || !rankings.rankings || !rankings.rankings.length) {
            body.innerHTML = '<p class="frc-muted">No rankings available</p>';
            return;
        }

        var headers = ['Rank', 'Team', 'Record'];
        if (rankings.sort_order_info && rankings.sort_order_info.length) {
            rankings.sort_order_info.forEach(function (s) { headers.push(s.name); });
        }

        var html = '<table class="frc-rankings-table"><thead><tr>';
        headers.forEach(function (h) { html += '<th>' + escHtml(h) + '</th>'; });
        html += '</tr></thead><tbody>';

        rankings.rankings.forEach(function (r) {
            var isUs = r.team_key === TEAM_KEY;
            html += '<tr class="' + (isUs ? 'our-team' : '') + '">';
            html += '<td>' + escHtml(r.rank) + '</td>';
            html += '<td>' + teamDisplay(r.team_key) + (isUs ? ' *' : '') + '</td>';
            var rec = r.record;
            html += '<td>' + escHtml(rec.wins + '-' + rec.losses + '-' + rec.ties) + '</td>';
            if (r.sort_orders) {
                r.sort_orders.forEach(function (v) {
                    html += '<td>' + (typeof v === 'number' ? v.toFixed(1) : escHtml(v)) + '</td>';
                });
            }
            html += '</tr>';
        });
        html += '</tbody></table>';
        body.innerHTML = html;
    }

    function renderMatches(matches) {
        var body = document.getElementById('frc-matches-body');
        if (!matches || !matches.length) {
            body.innerHTML = '<p class="frc-muted">No matches available</p>';
            return;
        }

        var sorted = sortMatches(matches);
        var now = Date.now();
        var nextFound = false;
        var html = '';

        sorted.forEach(function (m) {
            var alliance = getTeamAlliance(m);
            var played = m.actual_time || (m.alliances.red.score >= 0 && m.alliances.blue.score >= 0 &&
                (m.alliances.red.score > 0 || m.alliances.blue.score > 0));
            var isNext = !played && !nextFound && matchTime(m) > now;
            if (isNext) nextFound = true;

            var resultClass = '';
            if (played && alliance) {
                var won = m.winning_alliance === alliance;
                var tie = m.winning_alliance === '';
                resultClass = won ? 'win' : (tie ? 'tie' : 'loss');
            }

            html += '<div class="frc-match-row ' + (played ? 'played' : '') + ' ' + (isNext ? 'next' : '') + ' ' + resultClass + '">';
            html += '<div class="match-name">' + escHtml(formatMatchName(m)) + '</div>';
            html += '<div class="match-time">' + formatTime(m.predicted_time || m.time) + '</div>';
            html += '<div class="match-alliances">';

            // Red alliance
            html += '<div class="match-alliance red-alliance">';
            m.alliances.red.team_keys.forEach(function (tk) {
                var isOurs = tk === TEAM_KEY;
                html += '<span class="' + (isOurs ? 'team-ours' : '') + '">' + teamDisplay(tk) + '</span>';
            });
            if (played) html += '<span class="match-score">' + escHtml(m.alliances.red.score) + '</span>';
            html += '</div>';

            // Blue alliance
            html += '<div class="match-alliance blue-alliance">';
            m.alliances.blue.team_keys.forEach(function (tk) {
                var isOurs = tk === TEAM_KEY;
                html += '<span class="' + (isOurs ? 'team-ours' : '') + '">' + teamDisplay(tk) + '</span>';
            });
            if (played) html += '<span class="match-score">' + escHtml(m.alliances.blue.score) + '</span>';
            html += '</div>';

            html += '</div>';

            // Prediction badge
            var pred = predictions[m.key];
            if (pred && pred.redWinProb != null && alliance) {
                var ourProb = alliance === 'red' ? pred.redWinProb : (1 - pred.redWinProb);
                var pct = Math.round(ourProb * 100);
                if (played) {
                    // Show if prediction was right or wrong
                    var predCorrect = (pct >= 50 && resultClass === 'win') || (pct < 50 && resultClass === 'loss');
                    html += '<div class="match-pred ' + (predCorrect ? 'pred-correct' : 'pred-wrong') + '">' + pct + '%</div>';
                } else {
                    html += '<div class="match-pred ' + (pct >= 50 ? 'pred-favor' : 'pred-against') + '">' + pct + '%</div>';
                }
            } else {
                html += '<div class="match-pred"></div>';
            }

            html += '</div>';
        });

        body.innerHTML = html;

        // Scroll to next match
        var nextEl = body.querySelector('.frc-match-row.next');
        if (nextEl) nextEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }

    // --- Calendar & Notifications ---
    function getStreamUrl(eventDetails) {
        if (!eventDetails || !eventDetails.webcasts || !eventDetails.webcasts.length) return null;
        var yt = eventDetails.webcasts.filter(function (w) { return w.type === 'youtube'; })[0];
        if (yt) return 'https://www.youtube.com/watch?v=' + yt.channel;
        var tw = eventDetails.webcasts.filter(function (w) { return w.type === 'twitch'; })[0];
        if (tw) return 'https://www.twitch.tv/' + tw.channel;
        var iframe = eventDetails.webcasts.filter(function (w) { return w.type === 'iframe'; })[0];
        if (iframe) return iframe.channel;
        return null;
    }

    function getViewerUrl() {
        return window.location.origin + window.location.pathname;
    }

    function upcomingMatches(matches) {
        var now = Date.now();
        return matches.filter(function (m) {
            return !m.actual_time && matchTime(m) > now;
        }).sort(function (a, b) { return matchTime(a) - matchTime(b); });
    }

    function pad2(n) { return n < 10 ? '0' + n : '' + n; }

    function icsDate(ms) {
        var d = new Date(ms);
        return d.getUTCFullYear() + pad2(d.getUTCMonth() + 1) + pad2(d.getUTCDate()) + 'T' +
            pad2(d.getUTCHours()) + pad2(d.getUTCMinutes()) + pad2(d.getUTCSeconds()) + 'Z';
    }

    function escapeIcs(s) {
        return String(s == null ? '' : s)
            .replace(/\\/g, '\\\\')
            .replace(/;/g, '\\;')
            .replace(/,/g, '\\,')
            .replace(/\r?\n/g, '\\n');
    }

    function buildIcs(matches, eventDetails, includePast) {
        var streamUrl = getStreamUrl(eventDetails);
        var viewerUrl = getViewerUrl();
        var stamp = icsDate(Date.now());
        var locationStr = '';
        if (eventDetails) {
            var parts = [];
            if (eventDetails.name) parts.push(eventDetails.name);
            if (eventDetails.city) parts.push(eventDetails.city);
            if (eventDetails.state_prov) parts.push(eventDetails.state_prov);
            if (eventDetails.country) parts.push(eventDetails.country);
            locationStr = parts.join(', ');
        }
        var calName = 'FRC 5940 - ' + (eventDetails && eventDetails.name ? eventDetails.name : 'Matches');
        var lines = [
            'BEGIN:VCALENDAR',
            'VERSION:2.0',
            'PRODID:-//Vortex1//FRC 5940 BREAD//EN',
            'CALSCALE:GREGORIAN',
            'METHOD:PUBLISH',
            'X-WR-CALNAME:' + escapeIcs(calName)
        ];
        var iterMatches;
        if (includePast) {
            iterMatches = matches.slice()
                .filter(function (m) { return matchTime(m) > 0; })
                .sort(function (a, b) { return matchTime(a) - matchTime(b); });
        } else {
            iterMatches = upcomingMatches(matches);
        }
        iterMatches.forEach(function (m) {
            var startMs = matchTime(m);
            var endMs = startMs + MATCH_DURATION_MS;
            var name = formatMatchName(m);
            var alliance = getTeamAlliance(m);
            var summary = 'FRC 5940 - ' + name;
            var descLines = ['FRC 5940 BREAD' + (alliance ? ' on ' + alliance.toUpperCase() + ' alliance' : '') + '.'];
            if (streamUrl) descLines.push('Watch live: ' + streamUrl);
            descLines.push('Dashboard: ' + viewerUrl);
            lines.push('BEGIN:VEVENT');
            lines.push('UID:' + m.key + '@vortex1.dev');
            lines.push('DTSTAMP:' + stamp);
            lines.push('DTSTART:' + icsDate(startMs));
            lines.push('DTEND:' + icsDate(endMs));
            lines.push('SUMMARY:' + escapeIcs(summary));
            lines.push('DESCRIPTION:' + escapeIcs(descLines.join('\n')));
            if (locationStr) lines.push('LOCATION:' + escapeIcs(locationStr));
            if (streamUrl) lines.push('URL:' + streamUrl);
            lines.push('BEGIN:VALARM');
            lines.push('TRIGGER:-PT5M');
            lines.push('ACTION:DISPLAY');
            lines.push('DESCRIPTION:' + escapeIcs('FRC 5940 plays in 5 minutes - ' + name));
            lines.push('END:VALARM');
            lines.push('END:VEVENT');
        });
        lines.push('END:VCALENDAR');
        return lines.join('\r\n');
    }

    function downloadCalendar() {
        var upcoming = upcomingMatches(currentMatches);
        var matches = upcoming.length ? upcoming : currentMatches.slice().sort(function (a, b) { return matchTime(a) - matchTime(b); });
        if (!matches.length) {
            setReminderStatus('No matches available to export.');
            return;
        }
        var includePast = upcoming.length === 0;
        var ics = buildIcs(matches, currentEventDetails, includePast);
        var blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url;
        a.download = 'frc5940-' + (currentEventKey || 'matches') + '.ics';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
        var label = includePast ? 'past match' : 'upcoming match';
        setReminderStatus('Calendar downloaded — ' + matches.length + ' ' + label + (matches.length === 1 ? '' : 'es') + ' with 5-minute alarms.');
    }

    async function sendTestNotification() {
        if (!('Notification' in window)) {
            setReminderStatus('This browser does not support notifications.');
            return;
        }
        var perm = Notification.permission;
        if (perm === 'default') {
            perm = await Notification.requestPermission();
        }
        if (perm !== 'granted') {
            setReminderStatus('Notification permission denied. Enable it in your browser site settings to test alerts.');
            return;
        }
        var sample = pickSampleMatch();
        var streamUrl = getStreamUrl(currentEventDetails);
        var viewerUrl = getViewerUrl();
        var name = sample ? formatMatchName(sample) : 'Sample Match';
        var alliance = sample ? getTeamAlliance(sample) : null;
        var bodyParts = ['[TEST] BREAD plays in 5 minutes' + (alliance ? ' on ' + alliance.toUpperCase() + ' alliance' : '') + '.'];
        if (streamUrl) bodyParts.push('Watch: ' + streamUrl);
        bodyParts.push('Dashboard: ' + viewerUrl);
        var notif = new Notification('FRC 5940 - ' + name + ' (Test)', {
            body: bodyParts.join('\n'),
            icon: 'media/favicon.png',
            tag: 'frc5940-test',
            requireInteraction: true
        });
        notif.onclick = function () {
            window.focus();
            if (streamUrl) window.open(streamUrl, '_blank', 'noopener');
            notif.close();
        };
        setReminderStatus('Test notification sent. If you do not see it, check your OS notification settings (Do Not Disturb, Focus mode).');
    }

    function googleCalendarUrl(match, eventDetails) {
        var matchStartMs = matchTime(match);
        var startMs = matchStartMs - NOTIFY_LEAD_MS;
        var endMs = matchStartMs + MATCH_DURATION_MS;
        var name = formatMatchName(match);
        var alliance = getTeamAlliance(match);
        var streamUrl = getStreamUrl(eventDetails);
        var viewerUrl = getViewerUrl();
        var detailLines = [
            'FRC 5940 BREAD' + (alliance ? ' on ' + alliance.toUpperCase() + ' alliance' : '') + '.',
            'Match starts at ' + formatTime(matchStartMs / 1000) + ' — this event is set 5 minutes early as your heads-up.'
        ];
        if (streamUrl) detailLines.push('Watch live: ' + streamUrl);
        detailLines.push('Dashboard: ' + viewerUrl);
        var locParts = [];
        if (eventDetails) {
            if (eventDetails.name) locParts.push(eventDetails.name);
            if (eventDetails.city) locParts.push(eventDetails.city);
            if (eventDetails.state_prov) locParts.push(eventDetails.state_prov);
            if (eventDetails.country) locParts.push(eventDetails.country);
        }
        var params = new URLSearchParams({
            action: 'TEMPLATE',
            text: 'FRC 5940 - ' + name + ' (5 min warning)',
            dates: icsDate(startMs) + '/' + icsDate(endMs),
            details: detailLines.join('\n'),
            location: locParts.join(', ')
        });
        return 'https://calendar.google.com/calendar/render?' + params.toString();
    }

    function openGoogleCalendar() {
        var match = pickSampleMatch();
        if (!match) {
            setReminderStatus('No match available to add.');
            return;
        }
        var url = googleCalendarUrl(match, currentEventDetails);
        window.open(url, '_blank', 'noopener');
        var upcoming = upcomingMatches(currentMatches);
        var label = upcoming.length ? 'next match' : 'most recent match';
        setReminderStatus('Opened Google Calendar for the ' + label + ' (' + formatMatchName(match) + '). Event is scheduled 5 minutes before kickoff so it doubles as your reminder.');
    }

    function addAllToGoogleCalendar() {
        var upcoming = upcomingMatches(currentMatches);
        var matches = upcoming.length ? upcoming : currentMatches.slice().sort(function (a, b) { return matchTime(a) - matchTime(b); });
        if (!matches.length) {
            setReminderStatus('No matches available to add.');
            return;
        }
        downloadCalendar();
        window.open('https://calendar.google.com/calendar/u/0/r/settings/export', '_blank', 'noopener');
        setReminderStatus('Downloaded ' + matches.length + ' match' + (matches.length === 1 ? '' : 'es') + ' and opened Google Calendar. Scroll to "Import" in the new tab and select the .ics file — the 5-minute alarms will carry through.');
    }

    function openTestGoogleCalendar() {
        var sample = pickSampleMatch();
        var streamUrl = getStreamUrl(currentEventDetails);
        var viewerUrl = getViewerUrl();
        var name = sample ? formatMatchName(sample) : 'Sample Match';
        var alliance = sample ? getTeamAlliance(sample) : null;
        var now = Date.now();
        var matchStartMs = now + 6 * 60 * 1000;
        var startMs = matchStartMs - NOTIFY_LEAD_MS;
        var endMs = matchStartMs + MATCH_DURATION_MS;
        var detailLines = [
            '[TEST] FRC 5940 BREAD' + (alliance ? ' on ' + alliance.toUpperCase() + ' alliance' : '') + '. This event is for testing — ignore the time.'
        ];
        if (streamUrl) detailLines.push('Watch live: ' + streamUrl);
        detailLines.push('Dashboard: ' + viewerUrl);
        var locParts = [];
        if (currentEventDetails) {
            if (currentEventDetails.name) locParts.push(currentEventDetails.name);
            if (currentEventDetails.city) locParts.push(currentEventDetails.city);
            if (currentEventDetails.state_prov) locParts.push(currentEventDetails.state_prov);
            if (currentEventDetails.country) locParts.push(currentEventDetails.country);
        }
        var params = new URLSearchParams({
            action: 'TEMPLATE',
            text: '[TEST] FRC 5940 - ' + name + ' (5 min warning)',
            dates: icsDate(startMs) + '/' + icsDate(endMs),
            details: detailLines.join('\n'),
            location: locParts.join(', ')
        });
        window.open('https://calendar.google.com/calendar/render?' + params.toString(), '_blank', 'noopener');
        setReminderStatus('Opened Google Calendar with a test event. Save it — the entry will appear on your calendar in about 1 minute.');
    }

    function downloadTestCalendar() {
        var sample = pickSampleMatch();
        var streamUrl = getStreamUrl(currentEventDetails);
        var viewerUrl = getViewerUrl();
        var name = sample ? formatMatchName(sample) : 'Sample Match';
        var alliance = sample ? getTeamAlliance(sample) : null;
        var now = Date.now();
        var startMs = now + 6 * 60 * 1000;
        var endMs = startMs + MATCH_DURATION_MS;
        var descLines = ['[TEST] FRC 5940 BREAD' + (alliance ? ' on ' + alliance.toUpperCase() + ' alliance' : '') + '. This event is for testing — ignore the time.'];
        if (streamUrl) descLines.push('Watch live: ' + streamUrl);
        descLines.push('Dashboard: ' + viewerUrl);
        var lines = [
            'BEGIN:VCALENDAR',
            'VERSION:2.0',
            'PRODID:-//Vortex1//FRC 5940 BREAD//EN',
            'CALSCALE:GREGORIAN',
            'METHOD:PUBLISH',
            'X-WR-CALNAME:' + escapeIcs('FRC 5940 - Calendar Test'),
            'BEGIN:VEVENT',
            'UID:test-' + now + '@vortex1.dev',
            'DTSTAMP:' + icsDate(now),
            'DTSTART:' + icsDate(startMs),
            'DTEND:' + icsDate(endMs),
            'SUMMARY:' + escapeIcs('[TEST] FRC 5940 - ' + name),
            'DESCRIPTION:' + escapeIcs(descLines.join('\n'))
        ];
        if (streamUrl) lines.push('URL:' + streamUrl);
        lines.push(
            'BEGIN:VALARM',
            'TRIGGER:-PT5M',
            'ACTION:DISPLAY',
            'DESCRIPTION:' + escapeIcs('[TEST] FRC 5940 plays in 5 minutes - ' + name),
            'END:VALARM',
            'END:VEVENT',
            'END:VCALENDAR'
        );
        var blob = new Blob([lines.join('\r\n')], { type: 'text/calendar;charset=utf-8' });
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url;
        a.download = 'frc5940-calendar-test.ics';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
        setReminderStatus('Test calendar event downloaded. Import it now — the 5-minute alarm should fire in about 1 minute.');
    }

    function pickSampleMatch() {
        if (!currentMatches.length) return null;
        var upcoming = upcomingMatches(currentMatches);
        if (upcoming.length) return upcoming[0];
        var sorted = currentMatches.slice().sort(function (a, b) { return matchTime(b) - matchTime(a); });
        return sorted[0];
    }

    function clearScheduledNotifications() {
        scheduledNotifications.forEach(function (id) { clearTimeout(id); });
        scheduledNotifications = [];
    }

    function scheduleMatchNotifications() {
        clearScheduledNotifications();
        if (!('Notification' in window) || Notification.permission !== 'granted') return;
        if (localStorage.getItem(NOTIFY_PREF_KEY) !== '1') return;
        var streamUrl = getStreamUrl(currentEventDetails);
        var viewerUrl = getViewerUrl();
        var now = Date.now();
        var scheduled = 0;
        upcomingMatches(currentMatches).forEach(function (m) {
            var fireAt = matchTime(m) - NOTIFY_LEAD_MS;
            var delay = fireAt - now;
            if (delay <= 0 || delay > 2147483000) return;
            var name = formatMatchName(m);
            var alliance = getTeamAlliance(m);
            var id = setTimeout(function () {
                var bodyParts = ['BREAD plays in 5 minutes' + (alliance ? ' on ' + alliance.toUpperCase() + ' alliance' : '') + '.'];
                if (streamUrl) bodyParts.push('Watch: ' + streamUrl);
                bodyParts.push('Dashboard: ' + viewerUrl);
                var notif = new Notification('FRC 5940 - ' + name, {
                    body: bodyParts.join('\n'),
                    icon: 'media/favicon.png',
                    tag: 'frc5940-' + m.key,
                    requireInteraction: true
                });
                notif.onclick = function () {
                    window.focus();
                    if (streamUrl) window.open(streamUrl, '_blank', 'noopener');
                    notif.close();
                };
            }, delay);
            scheduledNotifications.push(id);
            scheduled++;
        });
        updateReminderUi(scheduled);
    }

    function setReminderStatus(msg) {
        var el = document.getElementById('frc-reminders-status');
        if (el) el.textContent = msg || '';
    }

    function updateReminderUi(scheduledCount) {
        var card = document.getElementById('frc-reminders');
        if (!card) return;
        card.style.display = '';
        var count = upcomingMatches(currentMatches).length;
        var countEl = document.getElementById('frc-reminders-count');
        if (countEl) {
            countEl.textContent = count ? (count + ' upcoming match' + (count === 1 ? '' : 'es')) : 'No upcoming matches';
        }
        var btn = document.getElementById('frc-btn-notify');
        if (btn) {
            if (!('Notification' in window)) {
                btn.textContent = 'Notifications unsupported';
                btn.disabled = true;
            } else if (Notification.permission === 'denied') {
                btn.textContent = 'Notifications blocked';
                btn.disabled = true;
            } else if (Notification.permission === 'granted' && localStorage.getItem(NOTIFY_PREF_KEY) === '1') {
                btn.textContent = 'Notifications On — Disable';
                btn.disabled = false;
                btn.classList.add('active');
            } else {
                btn.textContent = 'Enable Notifications';
                btn.disabled = false;
                btn.classList.remove('active');
            }
        }
        if (scheduledCount != null && scheduledCount > 0) {
            setReminderStatus(scheduledCount + ' alert' + (scheduledCount === 1 ? '' : 's') + ' scheduled. Keep this tab open to receive them.');
        }
    }

    async function toggleNotifications() {
        if (!('Notification' in window)) return;
        if (localStorage.getItem(NOTIFY_PREF_KEY) === '1' && Notification.permission === 'granted') {
            localStorage.removeItem(NOTIFY_PREF_KEY);
            clearScheduledNotifications();
            setReminderStatus('Notifications disabled.');
            updateReminderUi(0);
            return;
        }
        var perm = Notification.permission;
        if (perm === 'default') {
            perm = await Notification.requestPermission();
        }
        if (perm !== 'granted') {
            setReminderStatus('Notification permission denied. Enable it in your browser site settings to receive match alerts.');
            updateReminderUi(0);
            return;
        }
        localStorage.setItem(NOTIFY_PREF_KEY, '1');
        scheduleMatchNotifications();
    }

    // --- Data Loading ---
    async function loadEventData(eventKey) {
        if (!eventKey) return;
        currentEventKey = eventKey;
        markSeasonActive();

        try {
            var results = await Promise.all([
                fetchMatches(eventKey),
                fetchTeamStatus(eventKey),
                fetchRankings(eventKey),
                fetchEventDetails(eventKey),
                fetchStatboticsMatches(eventKey)
            ]);
            var matches = results[0];
            var status = results[1];
            var rankings = results[2];
            var eventDetails = results[3];
            var statMatches = results[4];

            currentMatches = matches || [];
            currentEventDetails = eventDetails;
            buildPredictionMap(statMatches);
            renderCountdown(matches);
            renderStream(eventDetails);
            renderTeamStatus(status);
            renderRankings(rankings);
            renderMatches(matches);
            scheduleMatchNotifications();
            updateReminderUi();
            updateTimestamp();
        } catch (err) {
            showError('Failed to load event data: ' + err.message);
        }
    }

    async function loadYear(year) {
        currentYear = year;
        currentEventKey = null;
        showError(null);

        try {
            var events = await fetchEvents(year);
            // Filter to official events (regionals, districts, championships)
            var official = events.filter(function (e) { return e.event_type <= 6; });
            renderEventSelector(official);
            seasonEvents = official;
            renderSeason(official, year);

            var autoEvent = findCurrentOrNextEvent(official);
            if (autoEvent) {
                currentEventKey = autoEvent.key;
                document.getElementById('frc-event').value = autoEvent.key;
                await loadEventData(autoEvent.key);
            }
        } catch (err) {
            showError('Failed to load events: ' + err.message);
        }
    }

    // --- Season schedule ---
    function todayStr() {
        var d = new Date();
        return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
    }

    function escHtml(s) {
        return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
        });
    }

    function eventPlace(ev) {
        return [ev.city, ev.state_prov].filter(Boolean).join(', ');
    }

    function daysUntil(dateStr) {
        var a = new Date(todayStr() + 'T12:00:00'), b = new Date(dateStr + 'T12:00:00');
        return Math.round((b - a) / 86400000);
    }

    function renderSeason(events, year) {
        var title = document.getElementById('frc-season-title');
        var body = document.getElementById('frc-season-body');
        var btn = document.getElementById('frc-btn-season-cal');
        title.textContent = year + ' Season';
        btn.style.display = events.length ? '' : 'none';
        if (!events.length) {
            body.innerHTML = '<p class="frc-muted">No events listed for ' + year + ' yet.</p>';
            return;
        }
        var today = todayStr();
        var html = '<ul class="frc-season-list">';
        events.forEach(function (ev) {
            var when;
            if (ev.start_date <= today && ev.end_date >= today) when = '<span class="frc-season-tag live">Happening now</span>';
            else if (ev.start_date > today) {
                var n = daysUntil(ev.start_date);
                when = '<span class="frc-season-tag">In ' + n + ' day' + (n === 1 ? '' : 's') + '</span>';
            } else when = '<span class="frc-season-tag done">Done</span>';
            var dates = formatEventDate(ev.start_date) + (ev.end_date !== ev.start_date ? ' \u2013 ' + formatEventDate(ev.end_date) : '');
            html += '<li><button type="button" class="frc-season-item' + (ev.key === currentEventKey ? ' active' : '') + '" data-key="' + escHtml(ev.key) + '">' +
                '<span class="frc-season-name">' + escHtml(ev.short_name || ev.name) +
                (ev.week != null && ev.event_type === 1 ? ' <span class="frc-muted">Week ' + (ev.week + 1) + '</span>' : '') + '</span>' +
                '<span class="frc-season-meta">' + dates + (eventPlace(ev) ? ' \u00b7 ' + escHtml(eventPlace(ev)) : '') + '</span>' +
                when + '</button></li>';
        });
        html += '</ul>';
        body.innerHTML = html;
        body.querySelectorAll('.frc-season-item').forEach(function (b) {
            b.addEventListener('click', function () {
                var key = b.getAttribute('data-key');
                document.getElementById('frc-event').value = key;
                loadEventData(key);
            });
        });
    }

    function markSeasonActive() {
        document.querySelectorAll('.frc-season-item').forEach(function (b) {
            b.classList.toggle('active', b.getAttribute('data-key') === currentEventKey);
        });
    }

    function downloadSeasonCalendar() {
        if (!seasonEvents.length) return;
        var stamp = icsDate(Date.now());
        var lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//vortex1.dev//FRC 5940 season//EN', 'CALSCALE:GREGORIAN',
            'X-WR-CALNAME:' + escapeIcs('BREAD 5940 ' + currentYear + ' season')];
        seasonEvents.forEach(function (ev) {
            var end = new Date(ev.end_date + 'T12:00:00');
            end.setDate(end.getDate() + 1);
            var endStr = end.getFullYear() + pad2(end.getMonth() + 1) + pad2(end.getDate());
            lines.push('BEGIN:VEVENT',
                'UID:' + ev.key + '-season@vortex1.dev',
                'DTSTAMP:' + stamp,
                'DTSTART;VALUE=DATE:' + ev.start_date.replace(/-/g, ''),
                'DTEND;VALUE=DATE:' + endStr,
                'SUMMARY:' + escapeIcs('BREAD 5940 @ ' + ev.name),
                'LOCATION:' + escapeIcs([ev.location_name, eventPlace(ev)].filter(Boolean).join(', ')),
                'URL:https://www.thebluealliance.com/event/' + ev.key,
                'DESCRIPTION:' + escapeIcs('Live matches: https://vortex1.dev/frc.html'),
                'END:VEVENT');
        });
        lines.push('END:VCALENDAR');
        var blob = new Blob([lines.join('\r\n') + '\r\n'], { type: 'text/calendar;charset=utf-8' });
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url;
        a.download = 'frc5940-' + currentYear + '-season.ics';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    }

    // Default to the season with the next event: after the last event of the
    // year, that's next year's (once TBA lists us for it).
    async function pickDefaultYear() {
        try {
            var events = await fetchEvents(THIS_YEAR);
            var today = todayStr();
            if (events.some(function (e) { return e.event_type <= 6 && e.end_date >= today; })) return THIS_YEAR;
            var next = await fetchEvents(THIS_YEAR + 1);
            if (next.some(function (e) { return e.event_type <= 6; })) return THIS_YEAR + 1;
        } catch (e) { /* fall through */ }
        return THIS_YEAR;
    }

    async function refreshData() {
        if (!currentEventKey) return;
        try {
            var results = await Promise.all([
                fetchMatches(currentEventKey),
                fetchTeamStatus(currentEventKey),
                fetchRankings(currentEventKey),
                fetchStatboticsMatches(currentEventKey)
            ]);
            currentMatches = results[0] || [];
            buildPredictionMap(results[3]);
            renderCountdown(results[0]);
            renderTeamStatus(results[1]);
            renderRankings(results[2]);
            renderMatches(results[0]);
            scheduleMatchNotifications();
            updateReminderUi();
            updateTimestamp();
        } catch (err) {
            // Silent fail on refresh — stale data is fine
        }
    }

    function startAutoRefresh() {
        clearInterval(refreshTimer);
        var interval = REFRESH_ACTIVE;
        refreshTimer = setInterval(refreshData, interval);
    }

    // --- Init ---
    function init() {
        renderYearSelector();
        showLoading(true);

        document.getElementById('frc-year').addEventListener('change', function () {
            loadYear(parseInt(this.value));
        });

        document.getElementById('frc-event').addEventListener('change', function () {
            if (this.value) loadEventData(this.value);
        });

        document.getElementById('frc-btn-calendar').addEventListener('click', downloadCalendar);
        document.getElementById('frc-btn-google').addEventListener('click', openGoogleCalendar);
        document.getElementById('frc-btn-google-all').addEventListener('click', addAllToGoogleCalendar);
        document.getElementById('frc-btn-notify').addEventListener('click', toggleNotifications);
        document.getElementById('frc-btn-test').addEventListener('click', sendTestNotification);
        document.getElementById('frc-btn-test-cal').addEventListener('click', downloadTestCalendar);
        document.getElementById('frc-btn-test-google').addEventListener('click', openTestGoogleCalendar);

        document.getElementById('frc-btn-season-cal').addEventListener('click', downloadSeasonCalendar);

        pickDefaultYear().then(function (y) {
            currentYear = y;
            document.getElementById('frc-year').value = y;
            return loadYear(y);
        }).then(function () {
            showLoading(false);
            showDashboard();
            startAutoRefresh();
        }).catch(function (err) {
            showLoading(false);
            showError('Failed to initialize: ' + err.message);
        });
    }

    document.addEventListener('DOMContentLoaded', init);
})();
