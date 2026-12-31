import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardPlus,
  FileSearch,
  Printer,
  RefreshCw,
  ShieldAlert,
  Stethoscope,
  UserPlus,
} from 'lucide-react';
import { PERMISSIONS } from '@pharmacy/shared';
import { apiRequest } from '../api/client';
import { useAuth } from '../context/AuthContext';

type Tab = 'prescriptions' | 'inpatient' | 'patients' | 'controlled';

export const ClinicalPage: React.FC = () => {
  const { user, locations, hasPermission } = useAuth();
  const [tab, setTab] = useState<Tab>('prescriptions');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const [patients, setPatients] = useState<any[]>([]);
  const [products, setProducts] = useState<any[]>([]);
  const [prescriptions, setPrescriptions] = useState<any[]>([]);
  const [medOrders, setMedOrders] = useState<any[]>([]);
  const [ddaEntries, setDdaEntries] = useState<any[]>([]);
  const [usersList, setUsersList] = useState<any[]>([]);

  // Patient creation
  const [ptName, setPtName] = useState('');
  const [ptSex, setPtSex] = useState<'MALE' | 'FEMALE' | 'OTHER' | 'UNSPECIFIED'>('FEMALE');
  const [ptPhone, setPtPhone] = useState('');
  const [ptAddress, setPtAddress] = useState('');
  const [ptStatus, setPtStatus] = useState<'OUTPATIENT' | 'INPATIENT'>('OUTPATIENT');
  const [ptWardId, setPtWardId] = useState('');

  // Allergy creation
  const [selectedPatient, setSelectedPatient] = useState<any | null>(null);
  const [allergenName, setAllergenName] = useState('');
  const [allergySeverity, setAllergySeverity] = useState<'MILD' | 'MODERATE' | 'SEVERE' | 'ANAPHYLAXIS'>('SEVERE');
  const [allergyReaction, setAllergyReaction] = useState('');

  // Prescription creation
  const [rxPatientId, setRxPatientId] = useState('');
  const [rxPrescriber, setRxPrescriber] = useState('');
  const [rxProductId, setRxProductId] = useState('');
  const [rxQty, setRxQty] = useState('10');
  const [rxDirections, setRxDirections] = useState('1 tablet twice daily after meals');
  const [rxOverrideReason, setRxOverrideReason] = useState('');
  const [witnessUserId, setWitnessUserId] = useState('');

  // Inpatient order creation
  const [ipPatientId, setIpPatientId] = useState('');
  const [ipWardId, setIpWardId] = useState('');
  const [ipSupplyLocId, setIpSupplyLocId] = useState('');
  const [ipPrescriber, setIpPrescriber] = useState('');
  const [ipProductId, setIpProductId] = useState('');
  const [ipQty, setIpQty] = useState('6');

  // Output modals
  const [labelText, setLabelText] = useState('');
  const [traceData, setTraceData] = useState<any | null>(null);

  const activeLocationId = user?.activeLocationId || locations[0]?.id || '';
  const wards = React.useMemo(() => locations.filter((l) => l.type === 'WARD'), [locations]);
  const pharmacies = React.useMemo(
    () => locations.filter((l) => l.type === 'DISPENSARY' || l.type === 'UNIT'),
    [locations],
  );

  const loadAll = useCallback(async () => {
    setError('');
    try {
      const [ptRes, prRes, rxRes, moRes, ddaRes] = await Promise.all([
        apiRequest<{ items: any[] }>('/api/clinical/patients'),
        apiRequest<{ items: any[] }>('/api/catalogue/products'),
        apiRequest<{ items: any[] }>('/api/clinical/prescriptions'),
        apiRequest<{ items: any[] }>('/api/clinical/medication-orders'),
        apiRequest<{ items: any[] }>('/api/clinical/controlled-register'),
      ]);
      setPatients(ptRes.items);
      setProducts(prRes.items);
      setPrescriptions(rxRes.items);
      setMedOrders(moRes.items);
      setDdaEntries(ddaRes.items);

      if (hasPermission(PERMISSIONS.USERS_VIEW)) {
        const uRes = await apiRequest<{ items: any[] }>('/api/users');
        setUsersList(uRes.items);
      }
    } catch (err: any) {
      setError(err.message);
    }
  }, [hasPermission]);

  useEffect(() => {
    if (!ipWardId && wards[0]) setIpWardId(wards[0].id);
    if (!ipSupplyLocId && pharmacies[0]) setIpSupplyLocId(pharmacies[0].id);
  }, [wards, pharmacies, ipWardId, ipSupplyLocId]);

  useEffect(() => {
    if (!rxProductId && products[0]) setRxProductId(products[0].id);
    if (!ipProductId && products[0]) setIpProductId(products[0].id);
  }, [products, rxProductId, ipProductId]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleCreatePatient = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setMessage('');
    try {
      const pt = await apiRequest<any>('/api/clinical/patients', {
        method: 'POST',
        body: JSON.stringify({
          fullName: ptName,
          sex: ptSex,
          phone: ptPhone,
          address: ptAddress,
          admissionStatus: ptStatus,
          wardLocationId: ptStatus === 'INPATIENT' ? ptWardId || wards[0]?.id || null : null,
        }),
      });
      setMessage(`Patient ${pt.fullName} (${pt.mrn}) registered with AES-256-GCM encrypted PII.`);
      setPtName('');
      setPtPhone('');
      setPtAddress('');
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const handleInspectPatient = async (id: string) => {
    setError('');
    try {
      const pt = await apiRequest<any>(`/api/clinical/patients/${id}`);
      setSelectedPatient(pt);
    } catch (err: any) {
      setError(err.message);
    }
  };

  const handleAddAllergy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedPatient) return;
    setError('');
    try {
      const pt = await apiRequest<any>(`/api/clinical/patients/${selectedPatient.id}/allergies`, {
        method: 'POST',
        body: JSON.stringify({
          allergenName,
          severity: allergySeverity,
          reaction: allergyReaction,
        }),
      });
      setSelectedPatient(pt);
      setAllergenName('');
      setAllergyReaction('');
      setMessage('Allergy recorded on patient profile.');
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const handleCreateRx = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setMessage('');
    try {
      const rx = await apiRequest<any>('/api/clinical/prescriptions', {
        method: 'POST',
        body: JSON.stringify({
          patientId: rxPatientId,
          locationId: activeLocationId,
          prescriberName: rxPrescriber,
          overrideReason: rxOverrideReason || undefined,
          lines: [{ productId: rxProductId, quantityBase: Number(rxQty), directions: rxDirections }],
        }),
      });
      setMessage(`Prescription ${rx.rx_number} created (Status: ${rx.status}).`);
      setRxOverrideReason('');
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const handleVerifyRx = async (id: string, approve: boolean) => {
    setError('');
    try {
      await apiRequest(`/api/clinical/prescriptions/${id}/verify`, {
        method: 'POST',
        body: JSON.stringify({ approve, notes: approve ? 'Clinically verified by Pharmacist' : 'Rejected on clinical review' }),
      });
      setMessage(approve ? 'Prescription verified.' : 'Prescription rejected.');
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const handleDispenseRx = async (id: string) => {
    setError('');
    try {
      const disp = await apiRequest<any>(`/api/clinical/prescriptions/${id}/dispense`, {
        method: 'POST',
        body: JSON.stringify({ witnessUserId: witnessUserId || undefined }),
      });
      setMessage(`Dispensed successfully (${disp.dispense_number}).`);
      const lbl = await apiRequest<any>(`/api/print/dispensing-label/${disp.id}`);
      setLabelText(lbl.plainText);
      const tr = await apiRequest<any>(`/api/clinical/trace/dispense/${disp.id}`);
      setTraceData(tr);
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const handleCreateIpOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setMessage('');
    try {
      const mo = await apiRequest<any>('/api/clinical/medication-orders', {
        method: 'POST',
        body: JSON.stringify({
          patientId: ipPatientId,
          wardLocationId: ipWardId,
          supplyingLocationId: ipSupplyLocId,
          prescriberName: ipPrescriber,
          lines: [{ productId: ipProductId, quantityBase: Number(ipQty), directions: 'Ward administration per chart' }],
        }),
      });
      setMessage(`Inpatient order ${mo.order_number} created (Status: ${mo.status}).`);
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const handleReviewIp = async (id: string) => {
    setError('');
    try {
      await apiRequest(`/api/clinical/medication-orders/${id}/review`, {
        method: 'POST',
        body: JSON.stringify({ notes: 'Reviewed for ward supply' }),
      });
      setMessage('Inpatient order reviewed by pharmacist.');
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const handleDispenseIp = async (id: string) => {
    setError('');
    try {
      const res = await apiRequest<any>(`/api/clinical/medication-orders/${id}/dispense`, {
        method: 'POST',
        body: JSON.stringify({ witnessUserId: witnessUserId || undefined }),
      });
      setMessage(`Issued to ward (${res.dispense.dispense_number}).`);
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  };

  return (
    <div>
      <div className="flex-between mb-16">
        <div>
          <h1>Clinical Dispensing, Inpatient & Controlled Drugs</h1>
          <p className="secondary-text">
            Prescription verification, allergy/duplicate checks, inpatient ward medication orders, and witness-verified Controlled Drug (DDA) register.
          </p>
        </div>
        <button type="button" className="btn" onClick={loadAll}>
          <RefreshCw size={18} />
          Refresh
        </button>
      </div>

      {error && (
        <div className="alert alert-error mb-16">
          <AlertTriangle size={20} />
          <span>{error}</span>
        </div>
      )}
      {message && (
        <div className="alert alert-success mb-16">
          <CheckCircle2 size={20} />
          <span>{message}</span>
        </div>
      )}

      <div className="flex gap-8 mb-16" style={{ flexWrap: 'wrap' }}>
        <button
          type="button"
          className={`btn ${tab === 'prescriptions' ? 'btn-primary' : ''}`}
          onClick={() => setTab('prescriptions')}
        >
          <Stethoscope size={18} />
          Prescriptions & Verification ({prescriptions.length})
        </button>
        <button
          type="button"
          className={`btn ${tab === 'inpatient' ? 'btn-primary' : ''}`}
          onClick={() => setTab('inpatient')}
        >
          <ClipboardPlus size={18} />
          Inpatient & Ward Orders ({medOrders.length})
        </button>
        <button
          type="button"
          className={`btn ${tab === 'patients' ? 'btn-primary' : ''}`}
          onClick={() => setTab('patients')}
        >
          <UserPlus size={18} />
          Patients & Allergies ({patients.length})
        </button>
        <button
          type="button"
          className={`btn ${tab === 'controlled' ? 'btn-primary' : ''}`}
          onClick={() => setTab('controlled')}
        >
          <ShieldAlert size={18} />
          Controlled Drug Register ({ddaEntries.length})
        </button>
      </div>

      {tab === 'prescriptions' && (
        <div className="grid-2" style={{ gap: 20 }}>
          <section className="card">
            <h2>New Outpatient Prescription</h2>
            <form onSubmit={handleCreateRx}>
              <div className="field">
                <label htmlFor="rx-pt">Patient</label>
                <select
                  id="rx-pt"
                  className="select"
                  value={rxPatientId}
                  onChange={(e) => setRxPatientId(e.target.value)}
                  required
                >
                  <option value="">Select patient...</option>
                  {patients.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.full_name} ({p.mrn}) {p.allergy_count > 0 ? `⚠ ${p.allergy_count} allergies` : ''}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="rx-prescriber">Prescriber Name</label>
                <input
                  id="rx-prescriber"
                  className="input"
                  value={rxPrescriber}
                  onChange={(e) => setRxPrescriber(e.target.value)}
                  placeholder="Dr. Musa Abdullahi"
                  required
                />
              </div>
              <div className="field">
                <label htmlFor="rx-prod">Medication</label>
                <select
                  id="rx-prod"
                  className="select"
                  value={rxProductId}
                  onChange={(e) => setRxProductId(e.target.value)}
                  required
                >
                  {products.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.brand_name} {p.strength} [{p.control_class}]
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid-2" style={{ gap: 12 }}>
                <div className="field">
                  <label htmlFor="rx-qty">Quantity (Base Units)</label>
                  <input
                    id="rx-qty"
                    type="number"
                    min="1"
                    className="input"
                    value={rxQty}
                    onChange={(e) => setRxQty(e.target.value)}
                    required
                  />
                </div>
                <div className="field">
                  <label htmlFor="rx-dir">Directions</label>
                  <input
                    id="rx-dir"
                    className="input"
                    value={rxDirections}
                    onChange={(e) => setRxDirections(e.target.value)}
                  />
                </div>
              </div>
              <div className="field">
                <label htmlFor="rx-override">Clinical Override Reason (required only if allergy/duplicate alert triggers)</label>
                <input
                  id="rx-override"
                  className="input"
                  value={rxOverrideReason}
                  onChange={(e) => setRxOverrideReason(e.target.value)}
                  placeholder="Leave blank unless overriding a clinical alert"
                />
              </div>
              <button type="submit" className="btn btn-primary">
                Create Prescription
              </button>
            </form>
          </section>

          <section className="card">
            <h2>Prescription Queue & Witness Selection</h2>
            <div className="field">
              <label htmlFor="witness-sel">Second Pharmacist Witness (required for Controlled Drugs)</label>
              <select
                id="witness-sel"
                className="select"
                value={witnessUserId}
                onChange={(e) => setWitnessUserId(e.target.value)}
              >
                <option value="">None (non-controlled items)</option>
                {usersList
                  .filter((u) => u.id !== user?.userId)
                  .map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.full_name} ({u.username})
                    </option>
                  ))}
              </select>
            </div>
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Rx No</th>
                    <th>Patient</th>
                    <th>Prescriber</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {prescriptions.map((rx) => (
                    <tr key={rx.id}>
                      <td><strong>{rx.rx_number}</strong></td>
                      <td>{rx.patient_name} ({rx.mrn})</td>
                      <td>{rx.prescriber_name}</td>
                      <td><span className="badge">{rx.status}</span></td>
                      <td>
                        <div className="flex gap-8">
                          {rx.status === 'PENDING_VERIFICATION' && hasPermission(PERMISSIONS.PRESCRIPTION_VERIFY) && (
                            <>
                              <button type="button" className="btn btn-sm btn-primary" onClick={() => handleVerifyRx(rx.id, true)}>
                                Verify
                              </button>
                              <button type="button" className="btn btn-sm btn-danger" onClick={() => handleVerifyRx(rx.id, false)}>
                                Reject
                              </button>
                            </>
                          )}
                          {rx.status === 'VERIFIED' && hasPermission(PERMISSIONS.DISPENSE_PERFORM) && (
                            <button type="button" className="btn btn-sm btn-primary" onClick={() => handleDispenseRx(rx.id)}>
                              Dispense & Label
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                  {!prescriptions.length && (
                    <tr>
                      <td colSpan={5} className="secondary-text">No prescriptions yet.</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {tab === 'inpatient' && (
        <div className="grid-2" style={{ gap: 20 }}>
          <section className="card">
            <h2>New Inpatient Medication Order</h2>
            <p className="secondary-text">
              Controlled by <code>WF.INPATIENT_DISPENSING</code> in Settings Centre.
            </p>
            <form onSubmit={handleCreateIpOrder}>
              <div className="field">
                <label htmlFor="ip-pt">Inpatient</label>
                <select id="ip-pt" className="select" value={ipPatientId} onChange={(e) => setIpPatientId(e.target.value)} required>
                  <option value="">Select patient...</option>
                  {patients.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.full_name} ({p.mrn}) — {p.admission_status}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid-2" style={{ gap: 12 }}>
                <div className="field">
                  <label htmlFor="ip-ward">Destination Ward</label>
                  <select id="ip-ward" className="select" value={ipWardId} onChange={(e) => setIpWardId(e.target.value)} required>
                    {wards.map((w) => (
                      <option key={w.id} value={w.id}>{w.name}</option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="ip-sup">Supplying Pharmacy</label>
                  <select id="ip-sup" className="select" value={ipSupplyLocId} onChange={(e) => setIpSupplyLocId(e.target.value)} required>
                    {pharmacies.map((p) => (
                      <option key={p.id} value={p.id}>{p.name}</option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="field">
                <label htmlFor="ip-doc">Prescribing Clinician</label>
                <input id="ip-doc" className="input" value={ipPrescriber} onChange={(e) => setIpPrescriber(e.target.value)} required />
              </div>
              <div className="grid-2" style={{ gap: 12 }}>
                <div className="field">
                  <label htmlFor="ip-prod">Medication</label>
                  <select id="ip-prod" className="select" value={ipProductId} onChange={(e) => setIpProductId(e.target.value)} required>
                    {products.map((p) => (
                      <option key={p.id} value={p.id}>{p.brand_name} {p.strength}</option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="ip-qty">Quantity</label>
                  <input id="ip-qty" type="number" min="1" className="input" value={ipQty} onChange={(e) => setIpQty(e.target.value)} required />
                </div>
              </div>
              <button type="submit" className="btn btn-primary">Create Inpatient Order</button>
            </form>
          </section>

          <section className="card">
            <h2>Inpatient Medication Orders</h2>
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Order No</th>
                    <th>Patient</th>
                    <th>Ward</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {medOrders.map((mo) => (
                    <tr key={mo.id}>
                      <td><strong>{mo.order_number}</strong></td>
                      <td>{mo.patient_name}</td>
                      <td>{mo.ward_name}</td>
                      <td><span className="badge">{mo.status}</span></td>
                      <td>
                        <div className="flex gap-8">
                          {mo.status === 'ORDERED' && hasPermission(PERMISSIONS.PRESCRIPTION_VERIFY) && (
                            <button type="button" className="btn btn-sm btn-primary" onClick={() => handleReviewIp(mo.id)}>
                              Review
                            </button>
                          )}
                          {mo.status === 'PHARMACIST_REVIEWED' && hasPermission(PERMISSIONS.DISPENSE_PERFORM) && (
                            <button type="button" className="btn btn-sm btn-primary" onClick={() => handleDispenseIp(mo.id)}>
                              Issue to Ward
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                  {!medOrders.length && (
                    <tr>
                      <td colSpan={5} className="secondary-text">No inpatient medication orders yet.</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {tab === 'patients' && (
        <div className="grid-2" style={{ gap: 20 }}>
          <section className="card">
            <h2>Register Patient</h2>
            <p className="secondary-text">
              Sensitive PII (phone, address) is encrypted at rest (AES-256-GCM) and every profile view is logged to the immutable audit trail.
            </p>
            <form onSubmit={handleCreatePatient}>
              <div className="field">
                <label htmlFor="pt-name">Full Name</label>
                <input id="pt-name" className="input" value={ptName} onChange={(e) => setPtName(e.target.value)} required />
              </div>
              <div className="grid-2" style={{ gap: 12 }}>
                <div className="field">
                  <label htmlFor="pt-sex">Sex</label>
                  <select id="pt-sex" className="select" value={ptSex} onChange={(e) => setPtSex(e.target.value as any)}>
                    <option value="FEMALE">Female</option>
                    <option value="MALE">Male</option>
                    <option value="OTHER">Other</option>
                    <option value="UNSPECIFIED">Unspecified</option>
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="pt-status">Status</label>
                  <select id="pt-status" className="select" value={ptStatus} onChange={(e) => setPtStatus(e.target.value as any)}>
                    <option value="OUTPATIENT">Outpatient</option>
                    <option value="INPATIENT">Inpatient</option>
                  </select>
                </div>
              </div>
              {ptStatus === 'INPATIENT' && (
                <div className="field">
                  <label htmlFor="pt-ward">Ward</label>
                  <select id="pt-ward" className="select" value={ptWardId} onChange={(e) => setPtWardId(e.target.value)}>
                    {wards.map((w) => (
                      <option key={w.id} value={w.id}>{w.name}</option>
                    ))}
                  </select>
                </div>
              )}
              <div className="field">
                <label htmlFor="pt-phone">Phone (Encrypted)</label>
                <input id="pt-phone" className="input" value={ptPhone} onChange={(e) => setPtPhone(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="pt-addr">Address (Encrypted)</label>
                <input id="pt-addr" className="input" value={ptAddress} onChange={(e) => setPtAddress(e.target.value)} />
              </div>
              <button type="submit" className="btn btn-primary">Save Patient</button>
            </form>
          </section>

          <section className="card">
            <h2>Patient Directory & Allergies</h2>
            <div className="table-wrap mb-16">
              <table className="table">
                <thead>
                  <tr>
                    <th>MRN</th>
                    <th>Name</th>
                    <th>Status</th>
                    <th>Allergies</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {patients.map((p) => (
                    <tr key={p.id}>
                      <td><strong>{p.mrn}</strong></td>
                      <td>{p.full_name} ({p.sex})</td>
                      <td>{p.admission_status}</td>
                      <td>{p.allergy_count}</td>
                      <td>
                        <button type="button" className="btn btn-sm" onClick={() => handleInspectPatient(p.id)}>
                          Inspect
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {selectedPatient && (
              <div style={{ borderTop: '2px solid #6B7280', paddingTop: 14 }}>
                <h3>{selectedPatient.fullName} ({selectedPatient.mrn})</h3>
                <p className="secondary-text">
                  Phone: {selectedPatient.phone || '—'} · Address: {selectedPatient.address || '—'}
                </p>
                <form onSubmit={handleAddAllergy} className="flex gap-8" style={{ flexWrap: 'wrap', marginBottom: 12 }}>
                  <input
                    className="input"
                    style={{ flex: 2 }}
                    placeholder="Allergen (e.g. Penicillin)"
                    value={allergenName}
                    onChange={(e) => setAllergenName(e.target.value)}
                    required
                  />
                  <select
                    className="select"
                    style={{ flex: 1 }}
                    value={allergySeverity}
                    onChange={(e) => setAllergySeverity(e.target.value as any)}
                  >
                    <option value="MILD">Mild</option>
                    <option value="MODERATE">Moderate</option>
                    <option value="SEVERE">Severe</option>
                    <option value="ANAPHYLAXIS">Anaphylaxis</option>
                  </select>
                  <input
                    className="input"
                    style={{ flex: 2 }}
                    placeholder="Reaction (e.g. Rash)"
                    value={allergyReaction}
                    onChange={(e) => setAllergyReaction(e.target.value)}
                  />
                  <button type="submit" className="btn btn-primary btn-sm">Add Allergy</button>
                </form>
                <ul>
                  {(selectedPatient.allergies || []).map((a: any) => (
                    <li key={a.id}>
                      <strong>{a.allergen_name}</strong> ({a.severity}) — {a.reaction || 'Documented allergy'}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>
        </div>
      )}

      {tab === 'controlled' && (
        <section className="card">
          <h2>Controlled Drug (DDA) Running Register</h2>
          <p className="secondary-text">
            Append-only statutory register recording every controlled drug movement with Pharmacist and independent Witness Pharmacist attribution.
          </p>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Entry No</th>
                  <th>Location</th>
                  <th>Medication</th>
                  <th>Batch</th>
                  <th>Patient</th>
                  <th className="num">Out</th>
                  <th className="num">Balance After</th>
                  <th>Pharmacist / Witness</th>
                </tr>
              </thead>
              <tbody>
                {ddaEntries.map((r) => (
                  <tr key={r.id}>
                    <td><strong>{r.entry_number}</strong></td>
                    <td>{r.location_name}</td>
                    <td>{r.brand_name} {r.strength}</td>
                    <td>{r.lot_number}</td>
                    <td>{r.patient_name || '—'}</td>
                    <td className="num">{Number(r.qty_out_base)}</td>
                    <td className="num"><strong>{Number(r.balance_after_base)}</strong></td>
                    <td>{r.pharmacist_name} / {r.witness_name || '—'}</td>
                  </tr>
                ))}
                {!ddaEntries.length && (
                  <tr>
                    <td colSpan={8} className="secondary-text">No Controlled Drug register entries recorded yet.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {(labelText || traceData) && (
        <div className="grid-2 mt-16" style={{ gap: 20 }}>
          {labelText && (
            <section className="card">
              <div className="flex-between mb-8">
                <h3><Printer size={18} /> Printable Dispensing Label</h3>
                <button type="button" className="btn btn-sm" onClick={() => setLabelText('')}>Close</button>
              </div>
              <pre style={{ background: '#F8FAFC', padding: 14, border: '1px solid #6B7280', overflowX: 'auto' }}>
                {labelText}
              </pre>
            </section>
          )}
          {traceData && (
            <section className="card">
              <div className="flex-between mb-8">
                <h3><FileSearch size={18} /> End-to-End Batch Provenance</h3>
                <button type="button" className="btn btn-sm" onClick={() => setTraceData(null)}>Close</button>
              </div>
              <p>
                <strong>Dispense:</strong> {traceData.dispenseNumber} · <strong>Patient:</strong> {traceData.patient.fullName} ({traceData.patient.mrn})
              </p>
              {traceData.batches.map((b: any, i: number) => (
                <div key={i} style={{ borderTop: '1px solid #CBD5E1', paddingTop: 8, marginTop: 8 }}>
                  <strong>{b.brandName}</strong> — Lot <code>{b.lotNumber}</code> (Exp: {String(b.expiryDate || '').slice(0, 10)})
                  <div className="secondary-text">
                    Supplier: {b.supplierOrigin?.supplier_name || 'Opening Import'} · PO: {b.supplierOrigin?.po_number || '—'} · GRN: {b.supplierOrigin?.grn_number || '—'}
                  </div>
                </div>
              ))}
            </section>
          )}
        </div>
      )}
    </div>
  );
};
