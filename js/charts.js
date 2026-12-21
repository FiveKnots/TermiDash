import { fmtIDR, fmtIDRFull, groupBy, sum, lastNDates, lastNMonths } from './utils.js';

/** Read active theme tokens from CSS custom properties */
function getThemeColors() {
  const style = getComputedStyle(document.documentElement);
  return {
    grid: style.getPropertyValue('--chart-grid').trim() || '#e2e8f0',
    tick: style.getPropertyValue('--text-dim').trim() || '#64748b',
    accent: style.getPropertyValue('--accent').trim() || '#c4841d',
    surface: style.getPropertyValue('--surface').trim() || '#ffffff',
    text: style.getPropertyValue('--text').trim() || '#0f172a',
  };
}

// ============================================================
// DONUT CHART — Revenue Proportion by Doc Type
// ============================================================
export const renderDonutChart = (data, docTypes, docColors, existingChart) => {
  const byType = groupBy(data, r => r.docType);
  const total = sum(data, 'jumlah') || 1;
  const labels = docTypes.filter(t => byType[t] && byType[t].length > 0);
  const values = labels.map(t => sum(byType[t] || [], 'jumlah'));
  const colors = labels.map(t => docColors[t] || '#64748b');
  const theme = getThemeColors();

  if (existingChart) existingChart.destroy();

  const canvas = document.getElementById('chart-donut');
  if (!canvas) return null;

  const ctx = canvas.getContext('2d');

  const newChart = new window.Chart(ctx, {
    type: 'doughnut',
    data: {
      labels,
      datasets: [{
        data: values,
        backgroundColor: colors,
        borderColor: theme.surface,
        borderWidth: 2,
        hoverOffset: 6,
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      cutout: '68%',
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: '#0f172a',
          titleColor: '#f8fafc',
          bodyColor: '#e2e8f0',
          padding: 10,
          cornerRadius: 6,
          callbacks: {
            label: c => ` ${c.label}: ${fmtIDRFull(c.parsed)} (${((c.parsed / total) * 100).toFixed(1)}%)`
          }
        }
      },
    }
  });

  // Render Custom HTML Legend with value & percentage
  const legendEl = document.getElementById('donut-legend');
  if (legendEl) {
    legendEl.innerHTML = labels.map((l, i) => {
      const pct = ((values[i] / total) * 100).toFixed(1);
      const count = (byType[l] || []).length;
      return `
        <div class="legend-item">
          <div class="legend-left">
            <span class="legend-dot" style="background:${colors[i]}"></span>
            <div>
              <div class="legend-name">${l}</div>
              <div class="legend-sub">${count.toLocaleString('id-ID')} dok</div>
            </div>
          </div>
          <div class="legend-right">
            <div class="legend-val">${fmtIDR(values[i])}</div>
            <div class="legend-pct">${pct}%</div>
          </div>
        </div>
      `;
    }).join('');
  }

  return newChart;
};

// ============================================================
// TREND CHART — Revenue Trend (up to 14 latest days in range)
// ============================================================
export const renderTrendChart = (data, existingChart) => {
  const dates = lastNDates(data, 14);
  if (existingChart) existingChart.destroy();
  if (dates.length === 0) return null;

  const byDate = groupBy(data.filter(r => dates.includes(r.dateStr)), r => r.dateStr);
  const values = dates.map(d => sum(byDate[d] || [], 'jumlah'));
  const labels = dates.map(d => d.slice(5)); // MM-DD
  const theme = getThemeColors();

  const canvas = document.getElementById('chart-trend');
  if (!canvas) return null;

  const ctx = canvas.getContext('2d');
  const gradient = ctx.createLinearGradient(0, 0, 0, 240);
  gradient.addColorStop(0, 'rgba(37, 99, 235, 0.22)');
  gradient.addColorStop(1, 'rgba(37, 99, 235, 0.0)');

  return new window.Chart(ctx, {
    type: 'line',
    data: {
      labels,
      datasets: [{
        label: 'Penerimaan',
        data: values,
        borderColor: '#2563eb',
        borderWidth: 2.2,
        pointBackgroundColor: '#2563eb',
        pointBorderColor: theme.surface,
        pointBorderWidth: 1.5,
        pointRadius: dates.length > 10 ? 3 : 4,
        pointHoverRadius: 6,
        fill: true,
        backgroundColor: gradient,
        tension: 0.3,
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: '#0f172a',
          titleColor: '#f8fafc',
          bodyColor: '#e2e8f0',
          padding: 10,
          cornerRadius: 6,
          callbacks: {
            title: items => {
              const idx = items[0]?.dataIndex;
              return idx != null ? `Tanggal ${dates[idx]}` : '';
            },
            label: c => ` Penerimaan: ${fmtIDRFull(c.parsed.y)}`
          }
        }
      },
      scales: {
        x: {
          grid: { display: false },
          ticks: {
            color: theme.tick,
            font: { family: 'JetBrains Mono', size: 10 },
            maxRotation: 0,
            autoSkip: true,
            maxTicksLimit: window.innerWidth <= 640 ? 5 : 10,
          },
        },
        y: {
          grid: { color: theme.grid },
          border: { display: false },
          ticks: {
            color: theme.tick,
            font: { family: 'JetBrains Mono', size: 10 },
            maxTicksLimit: 5,
            callback: v => fmtIDR(v)
          }
        }
      }
    }
  });
};

// ============================================================
// MONTHLY TREND CHART — Per Doc Type (Last 6 Months)
// ============================================================
export const renderMonthlyTrendChart = (data, docTypes, docColors, existingChart) => {
  const months = lastNMonths(data, 6);
  const byMonth = groupBy(data, r => r.monthStr);
  const theme = getThemeColors();

  if (existingChart) existingChart.destroy();
  if (months.length === 0) return null;

  const canvas = document.getElementById('chart-monthly-trend');
  if (!canvas) return null;

  const ctx = canvas.getContext('2d');

  return new window.Chart(ctx, {
    type: 'line',
    data: {
      labels: months,
      datasets: docTypes.map(t => ({
        label: t,
        data: months.map(m => sum((byMonth[m] || []).filter(r => r.docType === t), 'jumlah')),
        borderColor: docColors[t],
        backgroundColor: docColors[t] + '22',
        borderWidth: 2.2,
        pointRadius: 4,
        pointHoverRadius: 6,
        tension: 0.3,
        fill: false,
      }))
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: {
          position: 'top',
          align: 'end',
          labels: {
            color: theme.tick,
            usePointStyle: true,
            pointStyle: 'circle',
            boxWidth: 8,
            font: { family: 'Plus Jakarta Sans', size: 11, weight: '600' }
          }
        },
        tooltip: {
          backgroundColor: '#0f172a',
          padding: 10,
          cornerRadius: 6,
          callbacks: { label: c => ` ${c.dataset.label}: ${fmtIDRFull(c.parsed.y)}` }
        }
      },
      scales: {
        x: {
          grid: { display: false },
          ticks: { color: theme.tick, font: { family: 'JetBrains Mono', size: 11 } }
        },
        y: {
          grid: { color: theme.grid },
          border: { display: false },
          ticks: {
            color: theme.tick,
            font: { family: 'JetBrains Mono', size: 11 },
            callback: v => fmtIDR(v)
          }
        }
      }
    }
  });
};

// ============================================================
// PAYMENT CHANNEL HORIZONTAL BAR CHART (Analysis View)
// ============================================================
export const renderChannelChart = (data, existingChart) => {
  if (existingChart) existingChart.destroy();
  const canvas = document.getElementById('chart-payment-channel');
  if (!canvas || !data || data.length === 0) return null;

  const byChannel = groupBy(data, r => r.keterangan || '-');
  const entries = Object.entries(byChannel)
    .map(([label, rows]) => ({ label, rev: sum(rows, 'jumlah'), count: rows.length }))
    .sort((a, b) => b.rev - a.rev);

  const theme = getThemeColors();
  const ctx = canvas.getContext('2d');

  return new window.Chart(ctx, {
    type: 'bar',
    data: {
      labels: entries.map(e => e.label),
      datasets: [{
        label: 'Penerimaan',
        data: entries.map(e => e.rev),
        backgroundColor: ['#0f2942', '#2563eb', '#059669', '#d97706', '#0891b2', '#64748b'],
        borderRadius: 6,
        barThickness: 22,
      }]
    },
    options: {
      indexAxis: 'y',
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: '#0f172a',
          padding: 10,
          cornerRadius: 6,
          callbacks: {
            label: c => {
              const item = entries[c.dataIndex];
              return ` ${fmtIDRFull(item.rev)} (${item.count.toLocaleString('id-ID')} dok)`;
            }
          }
        }
      },
      scales: {
        x: {
          grid: { color: theme.grid },
          border: { display: false },
          ticks: { color: theme.tick, font: { family: 'JetBrains Mono', size: 10 }, callback: v => fmtIDR(v) }
        },
        y: {
          grid: { display: false },
          ticks: { color: theme.text, font: { family: 'Plus Jakarta Sans', size: 11, weight: '600' } }
        }
      }
    }
  });
};
