import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

function harness() {
  const storage = new Map();
  const notices = [];
  const doc = { addEventListener() {}, getElementById: () => null };
  const window = { location: { hostname: 'localhost' } };
  const source = readFileSync(new URL('../app.js', import.meta.url), 'utf8').replace(/\}\)\(\);\s*$/, `
    window.__test = { detectNightsBridgeColumns, detectGuestSheetColumns, resolveImportStay, extractImportNameParts, applyLinkedGuestSheet, renderNightsBridgeMappingPreview, renderGuestSheetMappingPreview, processNightsBridgeImport, State, DataStore, namePartsForResponse, splitImportFullName, downloadCSV, downloadMultiSheetExcel };
    loadStaffDashboard = async () => {};
    closeNightsBridgeModal = () => {};
  })();`);
  vm.runInNewContext(source, {window, document: doc, console, alert: m => notices.push(m), localStorage: {getItem: k=>storage.get(k), setItem: (k,v)=>storage.set(k,v)}});
  const h = window.__test;
  const bookings = [], responses = new Map();
  h.DataStore.getBookings = async () => bookings;
  h.DataStore.saveBooking = async b => { const i = bookings.findIndex(x=>x.nbid === b.nbid); if(i === -1) bookings.push(b); else bookings[i] = b; };
  h.DataStore.getResponse = async (nbid,suite) => responses.get(nbid+'_'+suite) || null;
  h.DataStore.saveResponse = async (nbid,suite,response,isComplete) => { responses.set(nbid+'_'+suite, {...response, Status: isComplete ? 'Complete' : 'Partial'}); };
  h.bookings = bookings; h.responses = responses; h.notices = notices; h.doc = doc;
  return h;
}

const headers = [
  'NBID','Room','Guest #','Guest Prefix','Guest Name','Guest Surname','Client Number',
  'Arrival Date','Last Night','Check-Out Date','Nationality','Room / Bed Configuration',
  'Dietary Information','Medical / Allergy Information','Insurance Information','Arrival Details','Departure Details','Number of Adults'
];
const sample = ['87654321','1 – Tibo','1','Dr','Alex Morgan','van Dijk','222',
  '2027-12-29','2027-12-31','2027-12-31','Dutch','Twin Beds','Vegetarian','Example allergy','Test insurance','Pickup 10h00','Road shuttle 09h30',2];

test('both mapping previews detect split names and every requested import field', () => {
  const h = harness();
  for (const detector of [h.detectNightsBridgeColumns, h.detectGuestSheetColumns]) {
    const parsed = detector([headers,sample]);
    assert.equal(parsed.titleIdx,3); assert.equal(parsed.firstNameIdx,4); assert.equal(parsed.surnameIdx,5);
    assert.equal(parsed.nameIdx,-1); assert.equal(parsed.countryIdx,10); assert.equal(parsed.bedIdx,11);
    assert.equal(parsed.dietIdx,12); assert.equal(parsed.medIdx,13); assert.equal(parsed.insuranceIdx,14);
    assert.equal(parsed.arrivalDetailsIdx,15); assert.equal(parsed.departureDetailsIdx,16);
    const name = h.extractImportNameParts(sample,parsed);
    assert.equal(name.fullName,'Dr Alex Morgan van Dijk');
  }
  const master = h.detectNightsBridgeColumns([headers,sample]);
  assert.equal(master.checkinIdx,7); assert.equal(master.lastNightIdx,8); assert.equal(master.checkoutIdx,9);
  const el = {style:{}, innerHTML:''};
  h.doc.getElementById = () => el;
  h.renderNightsBridgeMappingPreview(master);
  for (const label of ['Guest Prefix','Guest Name / Given Name','Guest Surname','Nationality','Room / Bed Configuration','Dietary Information','Medical / Allergy Information','Insurance Information','Arrival Information','Departure Information','Last Night','Check-Out Date']) assert.ok(el.innerHTML.includes(label), label);
});

test('Last Night + 1 is used across year end, and departure details are not a checkout date', () => {
  const h = harness();
  const master = h.detectNightsBridgeColumns([headers,sample]);
  const stay = h.resolveImportStay(sample,master);
  assert.equal(stay.checkIn,'2027-12-29'); assert.equal(stay.lastNight,'2027-12-31'); assert.equal(stay.checkOut,'2028-01-01'); assert.equal(stay.nights,3);
  const explicit = [...sample]; explicit[8]=''; explicit[9]='2028-01-02';
  assert.equal(h.resolveImportStay(explicit,master).checkOut,'2028-01-02');
  const invalid = [...sample]; invalid[8]='not-a-date';
  assert.equal(h.resolveImportStay(invalid,master),null);
  const simple = h.detectNightsBridgeColumns([['NBID','Room','Guest Name','Arrival Date','Last Night','Departure Details'],['76543210','2 Ussuri','Ms Taylor Reed','2027-02-27','2027-02-28','Transfer 9 am']]);
  assert.equal(simple.checkoutIdx,-1); assert.equal(simple.departureDetailsIdx,5);
  assert.equal(h.resolveImportStay(simple.dataRows[0],simple).checkOut,'2027-03-01');
  assert.equal(h.extractImportNameParts(simple.dataRows[0],simple).fullName,'Ms Taylor Reed');
});

test('master records retain all guest-specific details and normalized bed, with idempotent linking', async () => {
  const h = harness();
  const second = [...sample]; second[2]='2'; second[3]='Ms'; second[4]='Jamie'; second[5]='Doe'; second[6]='223'; second[10]='French'; second[12]='Gluten-free'; second[13]='None'; second[14]='Second policy';
  h.State.pendingParsedColumns=h.detectNightsBridgeColumns([headers,sample,second]);
  h.State.pendingGuestParsedColumns={nbidIdx:0, dataRows:[]}; // no second file needed
  await h.processNightsBridgeImport();
  assert.equal(h.bookings.length,1);
  const b=h.bookings[0], resp=h.responses.get('87654321_Tibo');
  assert.equal(b.checkOut,'2028-01-01'); assert.equal(b.lastNight,'2027-12-31'); assert.equal(b.suites[0].bedConfig,'Twin Beds');
  assert.equal(resp.Guest1Prefix,'Dr'); assert.equal(resp.Guest1FirstName,'Alex Morgan'); assert.equal(resp.Guest1Surname,'van Dijk');
  assert.equal(resp.Guest1Nationality,'Dutch'); assert.equal(resp.Guest1DietaryRequirements,'Vegetarian'); assert.equal(resp.Guest1HasDiet,'Yes'); assert.equal(resp.Guest1MedicalConditions,'Example allergy'); assert.equal(resp.Guest1HasMed,'Yes');
  assert.equal(resp.Guest1InsuranceDetails,'Test insurance'); assert.equal(resp.Guest1ArrivalDetails,'Pickup 10h00'); assert.equal(resp.Guest1DepartureDetails,'Road shuttle 09h30');
  assert.equal(resp.Guest2FullName,'Ms Jamie Doe'); assert.equal(resp.Guest2Nationality,'French'); assert.equal(resp.Guest2HasMed,'No');
  assert.equal(resp.Guest2InsuranceDetails,'Second policy'); assert.equal(resp.RoomConfiguration,'Twin Beds');
  await h.processNightsBridgeImport();
  assert.equal(h.bookings.length,1); assert.equal(h.responses.get('87654321_Tibo').Guest1InsuranceDetails,'Test insurance');
});

test('unknown rooms and conflicting guest slots are skipped rather than assigning medical details to another guest', async () => {
  const h = harness();
  const b={nbid:'87654321',checkIn:'2027-12-29',checkOut:'2028-01-01',guestCount:2,suites:[{name:'Tibo',guestCount:2,bedConfig:'King Bed'}]};
  const other=[...sample]; other[1]='Unknown room';
  h.responses.set(b.nbid+'_Tibo',{Guest1FullName:'Different Person'});
  const parsed=h.detectGuestSheetColumns([headers,other,sample]);
  const result=await h.applyLinkedGuestSheet(parsed,[b]);
  assert.equal(result.guestsLinkedCount,0); assert.equal(result.unmatchedGuestRows,2);
  assert.equal(h.responses.get(b.nbid+'_Tibo').Guest1MedicalConditions,undefined);
});
