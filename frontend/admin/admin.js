let currentAdminTab = 'pending';

async function loadAdminReports(status = 'pending') {
  currentAdminTab = status;
  const tableBody = document.getElementById('adminTableBody');
  if (!tableBody) return;
  document.querySelectorAll('.admin-nav-btn').forEach(btn => btn.classList.toggle('active', btn.dataset.tab === status));
  tableBody.innerHTML = '<tr><td colspan="5" class="text-center"><div class="spinner"></div></td></tr>';
  try {
    const { data: reports, error } = await supabaseClient
      .from('reports')
      .select('*, profiles!reports_user_id_fkey(email), report_images(id, image_url, is_primary)')
      .eq('status', status)
      .order('created_at', { ascending: false });
    if (error) throw error;
    if (!reports?.length) {
      tableBody.innerHTML = '<tr><td colspan="4" class="text-center"><div class="empty-state"><h3 class="empty-state-title">Tidak ada laporan</h3></div></td></tr>';
      return;
    }
    tableBody.innerHTML = reports.map(r => `
      <tr>
        <td>${new Date(r.created_at).toLocaleDateString('id-ID')}</td>
        <td><strong>${r.name}</strong></td>
        <td><span class="badge-status status-${r.status}">${getStatusLabel(r.status)}</span></td>
        <td><button class="btn btn-secondary" onclick="openReviewModal('${r.id}')" style="padding: 6px 14px; font-size: 0.85rem;">Tinjau</button></td>
      </tr>`).join('');
  } catch (err) {
    tableBody.innerHTML = '<tr><td colspan="5" class="text-center">Gagal memuat data</td></tr>';
  }
}

async function openReviewModal(reportId) {
  try {
    const { data: report, error } = await supabaseClient.from('reports').select('*, profiles!reports_user_id_fkey(email), report_images(*)').eq('id', reportId).single();
    if (error) throw error;
    const primaryImage = report.report_images?.find(i => i.is_primary)?.image_url;
    let facilities = Array.isArray(report.facilities) ? report.facilities : JSON.parse(report.facilities || '[]');
    const modal = document.createElement('div');
    modal.className = 'auth-modal show';
    modal.style.zIndex = '3000';
    modal.innerHTML = `
      <div class="auth-container review-modal-container">
        <div class="review-modal-header" style="display:flex;justify-content:space-between;align-items:center;">
          <h2 style="margin:0;">Tinjau Laporan</h2>
          <button class="auth-close" onclick="this.closest('.auth-modal').remove()" style="position:static;">×</button>
        </div>
        <div class="review-modal-content">
          ${primaryImage ? `<img src="${primaryImage}" class="review-image-preview">` : ''}
          <div class="review-details">
            <div class="review-item"><span class="review-label">Nama Toilet</span><span class="review-value">${report.name}</span></div>
            <div class="review-item"><span class="review-label">Alamat</span><span class="review-value">${report.address}</span></div>
            <div class="review-item"><span class="review-label">Pelapor</span><span class="review-value">${report.profiles?.email || '-'}</span></div>
            <div class="review-item"><span class="review-label">Fasilitas</span><span class="review-value">${facilities.map(f => getFacilityLabel(f)).join(', ') || '-'}</span></div>
            <div class="review-item"><span class="review-label">Kenyamanan</span><span class="review-value">${'Rating: ' + report.comfort}</span></div>
            <div class="review-item"><span class="review-label">Harga</span><span class="review-value">${report.price_type === 'gratis' ? 'Gratis' : formatCurrency(report.price)}</span></div>
            ${report.rejection_reason ? `<div class="review-item" style="background:#fff5f5;padding:10px;border-radius:8px;border:1px solid #fed7d7;"><span class="review-label" style="color:#e74c3c;">Alasan Penolakan</span><span class="review-value">${report.rejection_reason}</span></div>` : ''}
            ${report.description ? `<div class="review-item"><span class="review-label">Deskripsi</span><span class="review-value">${report.description}</span></div>` : ''}
          </div>
          ${report.status === 'pending' ? `
            <div class="review-actions"><button class="btn-approve" id="btnApprove">Setujui</button><button class="btn-reject" id="btnReject">Tolak</button></div>
            <div class="reject-reason-box" id="rejectBox" style="display:none;"><textarea id="rejectReason" class="reject-textarea" placeholder="Alasan penolakan..."></textarea><button class="btn-reject" style="width:100%;" id="btnConfirmReject">Konfirmasi Penolakan</button></div>
          ` : ''}
        </div>
      </div>`;
    document.body.appendChild(modal);
    modal.querySelector('#btnApprove')?.addEventListener('click', async () => {
      if (!confirm('Setujui laporan ini?')) return;
      try {
        const { data: newToilet, error: tErr } = await supabaseClient.from('toilets').insert({
          name: report.name, latitude: report.latitude, longitude: report.longitude, address: report.address,
          floor: report.floor, price_type: report.price_type, price: report.price, comfort: report.comfort,
          description: report.description, facilities: report.facilities, status: 'approved'
        }).select().single();
        if (tErr) throw tErr;
        if (report.report_images?.length) {
          await supabaseClient.from('toilet_images').insert(report.report_images.map(img => ({ toilet_id: newToilet.id, image_url: img.image_url, is_primary: img.is_primary })));
        }
        await supabaseClient.from('reports').update({ status: 'approved', reviewed_at: new Date().toISOString(), reviewed_by: currentUser.id }).eq('id', reportId);
        showToast('Laporan disetujui'); modal.remove(); loadAdminReports(currentAdminTab);
      } catch (err) { showToast(err.message, 'error'); }
    });
    modal.querySelector('#btnReject')?.addEventListener('click', () => modal.querySelector('#rejectBox').style.display = 'block');
    modal.querySelector('#btnConfirmReject')?.addEventListener('click', async () => {
      const reason = modal.querySelector('#rejectReason').value.trim();
      if (!reason) return showToast('Alasan wajib diisi', 'error');
      try {
        await supabaseClient.from('reports').update({ status: 'rejected', rejection_reason: reason, reviewed_at: new Date().toISOString(), reviewed_by: currentUser.id }).eq('id', reportId);
        showToast('Laporan ditolak'); modal.remove(); loadAdminReports(currentAdminTab);
      } catch (err) { showToast(err.message, 'error'); }
    });
  } catch (err) { showToast(err.message, 'error'); }
}

async function loadMyReports() {
  const container = document.getElementById('myReportsList');
  if (!container) return;
  container.innerHTML = '<div class="spinner"></div>';
  try {
    const { data: reports, error } = await supabaseClient.from('reports').select('*, report_images(*)').eq('user_id', currentUser.id).order('created_at', { ascending: false });
    if (error) throw error;
    if (!reports?.length) {
      container.innerHTML = '<div class="empty-state">Belum ada laporan</div>';
      return;
    }
    container.innerHTML = reports.map(r => {
      const primaryImage = r.report_images?.find(i => i.is_primary)?.image_url;
      return `
        <div class="report-card">
          <div class="report-card-header"><div><h3>${r.name}</h3><p>${r.address}</p></div>${getStatusBadge(r.status)}</div>
          ${primaryImage ? `<img src="${primaryImage}" style="width:100%;height:160px;object-fit:cover;margin-bottom:12px;">` : ''}
          ${r.status === 'rejected' && r.rejection_reason ? `<div style="background:#FFEBEB;color:#D63031;padding:10px;margin-bottom:12px;">${r.rejection_reason}</div>` : ''}
          <div class="report-card-actions">
            ${r.status === 'pending' ? `<button class="btn btn-primary" onclick="editReport('${r.id}')">Edit</button><button class="btn btn-danger" onclick="cancelReport('${r.id}')">Hapus</button>` : 
              r.status === 'rejected' ? `<button class="btn btn-secondary" onclick="copyRejectedReport('${r.id}')">Buat Baru</button><button class="btn btn-danger" onclick="cancelReport('${r.id}')">Hapus</button>` : ''}
          </div>
        </div>`;
    }).join('');
  } catch (err) { container.innerHTML = 'Gagal memuat data'; }
}

window.cancelReport = async function(id) {
  if (!confirm('Hapus laporan ini?')) return;
  try {
    const { error } = await supabaseClient.from('reports').delete().eq('id', id).eq('user_id', currentUser.id);
    if (error) throw error;
    showToast('Laporan dihapus'); loadMyReports();
  } catch (err) { showToast(err.message, 'error'); }
};

window.editReport = id => window.location.href = `../pages/report.html?reportId=${id}&mode=edit`;

window.copyRejectedReport = async function(id) {
  try {
    const { data: r, error } = await supabaseClient.from('reports').select('*').eq('id', id).single();
    if (error) throw error;
    const p = new URLSearchParams({ mode: 'copy', name: r.name||'', priceType: r.price_type||'gratis', comfort: r.comfort||3, description: r.description||'', facilities: r.facilities||'[]', lat: r.latitude||'', lng: r.longitude||'' });
    window.location.href = `../pages/report.html?${p.toString()}`;
  } catch (err) { showToast('Gagal menyalin data', 'error'); }
};

async function loadToilets() {
  const tableBody = document.getElementById('adminTableBody');
  if (!tableBody) return;
  document.querySelectorAll('.admin-nav-btn').forEach(btn => btn.classList.toggle('active', btn.dataset.tab === 'toilets'));
  tableBody.innerHTML = '<tr><td colspan="4" class="text-center"><div class="spinner"></div></td></tr>';
  try {
    const { data: toilets, error } = await supabaseClient.from('toilets').select('id, name, address, comfort, created_at').eq('status', 'approved').order('created_at', { ascending: false });
    if (error) throw error;
    if (!toilets?.length) { tableBody.innerHTML = '<tr><td colspan="4" class="text-center">Tidak ada toilet</td></tr>'; return; }
    tableBody.innerHTML = toilets.map(t => `
      <tr>
        <td>${new Date(t.created_at).toLocaleDateString('id-ID')}</td>
        <td><strong>${t.name}</strong><br><small>${t.address}</small></td>
        <td>Rating: ${t.comfort}</td>
        <td><button class="btn btn-secondary" onclick="openEditToiletModal('${t.id}')">Edit</button></td>
      </tr>`).join('');
  } catch (err) { tableBody.innerHTML = '<tr><td colspan="4">Gagal memuat data</td></tr>'; }
}

async function openEditToiletModal(id) {
  try {
    const { data: t, error } = await supabaseClient.from('toilets').select('*').eq('id', id).single();
    if (error) throw error;
    const facs = Array.isArray(t.facilities) ? t.facilities : JSON.parse(t.facilities || '[]');
    const allFacs = [{k:'air',l:'Air'}, {k:'wastafel',l:'Wastafel'}, {k:'pria',l:'Pria'}, {k:'wanita',l:'Wanita'}, {k:'difabel',l:'Difabel'}, {k:'ruang_ganti',l:'Ganti'}, {k:'staff_only',l:'Staff'}, {k:'duduk',l:'Duduk'}];
    const modal = document.createElement('div');
    modal.className = 'auth-modal show';
    modal.style.zIndex = '3000';
    modal.innerHTML = `
      <div class="auth-container review-modal-container">
        <div class="review-modal-header" style="display:flex;justify-content:space-between;align-items:center;"><h2 style="margin:0;">Edit Toilet</h2><button class="auth-close" onclick="this.closest('.auth-modal').remove()" style="position:static;">×</button></div>
        <div class="review-modal-content">
          <form id="editForm">
            <div class="review-item"><label class="review-label">Nama</label><input type="text" id="en" class="input" value="${t.name}" required></div>
            <div class="review-item"><label class="review-label">Alamat</label><textarea id="ea" class="textarea" rows="2" required>${t.address}</textarea></div>
            <div class="review-item"><label class="review-label">Lantai</label><input type="text" id="ef" class="input" value="${t.floor || ''}"></div>
            <div class="review-item"><label class="review-label">Deskripsi</label><textarea id="ed" class="textarea">${t.description || ''}</textarea></div>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
              <div class="review-item"><label class="review-label">Lat</label><input type="number" id="elat" class="input" value="${t.latitude}" step="any" required></div>
              <div class="review-item"><label class="review-label">Lng</label><input type="number" id="elng" class="input" value="${t.longitude}" step="any" required></div>
            </div>
            <div class="review-item"><label class="review-label">Tipe</label><select id="ept" class="select"><option value="gratis" ${t.price_type==='gratis'?'selected':''}>Gratis</option><option value="berbayar" ${t.price_type==='berbayar'?'selected':''}>Berbayar</option></select></div>
            <div class="review-item" id="pw" style="display:${t.price_type==='berbayar'?'block':'none'}"><label class="review-label">Harga</label><input type="number" id="ep" class="input" value="${t.price||0}"></div>
            <div class="review-item"><label class="review-label">Kenyamanan (1-5)</label><input type="number" id="ec" class="input" value="${t.comfort}" min="1" max="5"></div>
            <div class="review-item"><label class="review-label">Fasilitas</label><div style="display:grid;grid-template-columns:1fr 1fr;gap:5px;">
              ${allFacs.map(f=>`<label><input type="checkbox" name="f" value="${f.k}" ${facs.includes(f.k)?'checked':''}> ${f.l}</label>`).join('')}
            </div></div>
            <div class="review-actions"><button type="submit" class="btn-approve">Simpan</button><button type="button" class="btn-reject" onclick="this.closest('.auth-modal').remove()">Batal</button></div>
          </form>
        </div>
      </div>`;
    document.body.appendChild(modal);
    modal.querySelector('#ept').onchange = e => modal.querySelector('#pw').style.display = e.target.value === 'berbayar' ? 'block' : 'none';
    modal.querySelector('#editForm').onsubmit = async (e) => {
      e.preventDefault();
      const data = {
        name: modal.querySelector('#en').value.trim(), address: modal.querySelector('#ea').value.trim(), floor: modal.querySelector('#ef').value.trim()||null,
        description: modal.querySelector('#ed').value.trim()||null, latitude: parseFloat(modal.querySelector('#elat').value),
        longitude: parseFloat(modal.querySelector('#elng').value), price_type: modal.querySelector('#ept').value,
        price: modal.querySelector('#ept').value === 'berbayar' ? parseInt(modal.querySelector('#ep').value||0) : 0,
        comfort: parseInt(modal.querySelector('#ec').value), facilities: Array.from(modal.querySelectorAll('input[name="f"]:checked')).map(c=>c.value)
      };
      try {
        const { error } = await supabaseClient.from('toilets').update(data).eq('id', id);
        if (error) throw error;
        showToast('Berhasil diperbarui'); modal.remove(); loadToilets();
      } catch (err) { showToast(err.message, 'error'); }
    };
  } catch (err) { showToast(err.message, 'error'); }
}
