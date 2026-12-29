import test from 'node:test';
import assert from 'node:assert/strict';
import '../common/completion.js';
const {evaluateSuiteCompletion: evaluate}=globalThis.KishindoCompletion;
const suite={name:'Tibo',guestCount:2};
const booking={checkIn:'2027-04-01',checkOut:'2027-04-03',guestCount:3,suites:[suite,{name:'Ussuri',guestCount:1}]};
function full(){
  const form={PrimaryEmail:'guest@example.com',CheckInDate:booking.checkIn,CheckOutDate:booking.checkOut,HasGuest2:'Yes',HasGuest3:'No',BookingAgency:'N/A',ReasonsForStay:['N/A'],ReasonsForStayOther:'N/A',EmergencyContactDetails:'N/A',InsuranceDetails:'N/A',AdditionalInformation:'N/A',HowDidYouHear:'N/A',RoomConfiguration:'Twin Beds',TransportMethod:['Private transfer'],ArrivalDetails:'Transfer pickup 10:00',DepartureDetails:'Return shuttle 09:00',CheckInTime:'14h00',InboundFlightUsed:'No',OutboundFlightUsed:'No',GuestContactNumbers:'+00 123456789'};
  for(let i=1;i<=2;i++)Object.assign(form,{['Guest'+i+'FullName']:'Synthetic Guest '+i,['Guest'+i+'Type']:'Adult',['Guest'+i+'VisitedBefore']:'No',['Guest'+i+'DOB']:'1975-04-03',['Guest'+i+'Nationality']:'Canadian',['Guest'+i+'HasDiet']:'No',['Guest'+i+'HasMed']:'No'});
  return form;
}
test('all applicable answers for both allocated guests, including explicit N/A, make a suite complete',()=>{
 const result=evaluate(booking,suite,full());assert.equal(result.status,'Complete');assert.equal(result.completed,result.required);assert.deepEqual(result.outstanding,[]);
});
test('no saved responses is Pending; a stale Complete flag cannot override missing required fields',()=>{
 assert.equal(evaluate(booking,suite,null).status,'Pending');
 assert.equal(evaluate(booking,suite,{Status:'Complete'}).status,'Pending');
 const form=full();delete form.Guest2DOB;delete form.Guest2Nationality;delete form.DepartureDetails;form.Status='Complete';
 const result=evaluate(booking,suite,form);assert.equal(result.status,'Partial');
 assert.deepEqual(result.outstanding.map(x=>x.field),['Guest2DOB','Guest2Nationality','DepartureDetails']);
});
test('declaring a medical condition or dietary need requires actual information; No is a real answer',()=>{
 const form=full();form.Guest2HasDiet='Yes';form.Guest2HasMed='Yes';form.Guest2MedicalConditions='TBC';
 assert.deepEqual(evaluate(booking,suite,form).outstanding.map(x=>x.field),['Guest2DietaryRequirements','Guest2MedicalConditions']);
 form.Guest2DietaryRequirements='Example diet';form.Guest2MedicalConditions='Example condition';assert.equal(evaluate(booking,suite,form).status,'Complete');
 form.Guest2HasMed='No';assert.equal(evaluate(booking,suite,form).outstanding[0].field,'Guest2HasMedConflict');
});
test('allocated guests cannot be omitted by selecting No',()=>{
 const form=full();form.HasGuest2='No';delete form.Guest2FullName;
 const result=evaluate(booking,suite,form);assert.equal(result.guestCount,2);assert.equal(result.status,'Partial');
 assert.ok(result.outstanding.some(x=>x.field==='HasGuest2'));assert.ok(result.outstanding.some(x=>x.field==='Guest2FullName'));
});
test('valid dates and actual nationality and travel information are required',()=>{
 const form=full();form.Guest1DOB='1975-02-30';form.Guest2DOB='2099-01-01';form.Guest1Nationality='TBC';form.CheckOutDate='2027-04-02';form.ArrivalDetails='To be advised';form.DepartureDetails='N/A';
 const missing=evaluate(booking,suite,form).outstanding.map(x=>x.field);
 for(const f of ['Guest1DOB','Guest2DOB','Guest1Nationality','CheckOutDate','ArrivalDetails','DepartureDetails'])assert.ok(missing.includes(f),f);
});
test('a single guest in a separate suite is not required to fill in other suite guests',()=>{
 const form=full();for(const k of Object.keys(form))if(k.startsWith('Guest2')||k==='HasGuest2')delete form[k];
 form.HasGuest2='No';
 assert.equal(evaluate(booking,booking.suites[1],form).status,'Complete');assert.equal(evaluate(booking,suite,form).status,'Partial');
});
test('celebration details are mandatory only when a celebration is selected',()=>{
 const form=full();form.ReasonsForStay=['A special occasion or celebration'];
 assert.equal(evaluate(booking,suite,form).outstanding[0].field,'SpecialOccasions');
 form.SpecialOccasions='Anniversary';assert.equal(evaluate(booking,suite,form).status,'Complete');
});
test('legacy per-guest arrival and departure details count only when supplied for every allocated guest',()=>{
 const form=full();delete form.ArrivalDetails;delete form.DepartureDetails;form.Guest1ArrivalDetails='Pickup 09:00';form.Guest1DepartureDetails='Pickup 10:00';
 assert.deepEqual(evaluate(booking,suite,form).outstanding.map(x=>x.field),['ArrivalDetails','DepartureDetails']);
 form.Guest2ArrivalDetails='Pickup 09:00';form.Guest2DepartureDetails='Pickup 10:00';
 assert.equal(evaluate(booking,suite,form).status,'Complete');
});

test('flight confirmation is mandatory, airline and local time required only for flights, number or explicit N/A',()=>{
 const form=full();delete form.InboundFlightUsed;delete form.OutboundFlightUsed;
 assert.deepEqual(evaluate(booking,suite,form).outstanding.map(x=>x.field),['InboundFlightUsed','OutboundFlightUsed']);
 form.InboundFlightUsed='Yes';form.OutboundFlightUsed='No';
 assert.deepEqual(evaluate(booking,suite,form).outstanding.map(x=>x.field),['InboundAirline','InboundFlightNumber','InboundFlightTime']);
 form.InboundAirline='Example Airline';form.InboundFlightNumber='N/A';form.InboundFlightTime='25:99';
 assert.deepEqual(evaluate(booking,suite,form).outstanding.map(x=>x.field),['InboundFlightTime']);
 form.InboundFlightTime='10:20';assert.equal(evaluate(booking,suite,form).status,'Complete');
 form.OutboundFlightUsed='Yes';form.OutboundAirline='Example Charter';form.OutboundFlightNumber='AB123';form.OutboundFlightTime='13:15';
 assert.equal(evaluate(booking,suite,form).status,'Complete');
});

test('flight times accept Excel local clock fractions and valid time formats',()=>{
 const norm=globalThis.KishindoCompletion.normalizeFlightTime;
 assert.equal(norm(10.5/24),'10:30');assert.equal(norm(0),'00:00');
 assert.equal(norm('10h20'),'10:20');assert.equal(norm('4:15 PM'),'16:15');
 assert.equal(norm('24:01'),'');assert.equal(norm('TBC'),'');assert.equal(norm(45000),'');
});

test('every previously optional visible field requires an answer or explicit N/A',()=>{
 const form=full();
 const keys=['BookingAgency','ReasonsForStay','ReasonsForStayOther','EmergencyContactDetails','InsuranceDetails','AdditionalInformation','HowDidYouHear'];
 for(const key of keys){
   const missing={...form};delete missing[key];
   const result=evaluate(booking,suite,missing);
   assert.equal(result.status,'Partial',key);assert.deepEqual(result.outstanding.map(x=>x.field),[key],key);
   missing[key]=key==='ReasonsForStay'?['TBC']:'TBC';
   assert.equal(evaluate(booking,suite,missing).status,'Partial',key);
 }
 assert.equal(evaluate(booking,suite,{...form,ReasonsForStay:['N/A','Tiger photography']}).status,'Partial');
 assert.equal(evaluate(booking,suite,{...form,ReasonsForStay:['Tiger photography'],AdditionalInformation:'None',BookingAgency:'Private Direct'}).status,'Complete');
});
test('conditional travel, flight, visit and suite occupancy questions are only required when applicable',()=>{
 const form=full();
 form.TransportMethod=['Self-driving'];form.Guest1VisitedBefore='Yes';
 assert.deepEqual(evaluate(booking,suite,form).outstanding.map(x=>x.field),['Guest1VisitYear','SelfDriveDeparture']);
 form.Guest1VisitYear='N/A';form.SelfDriveDeparture='N/A';
 assert.deepEqual(evaluate(booking,suite,form).outstanding.map(x=>x.field),['SelfDriveDeparture']);
 form.SelfDriveDeparture='Bloemfontein';
 assert.equal(evaluate(booking,suite,form).status,'Complete');
 delete form.HasGuest3;
 assert.deepEqual(evaluate(booking,suite,form).outstanding.map(x=>x.field),['HasGuest3']);
 assert.equal(evaluate(booking,{name:'Zaria',guestCount:2},form).status,'Complete');
 form.HasGuest3='Yes';form.HasGuest4='Yes';
 for(let i=3;i<=4;i++)for(const suffix of ['FullName','Type','VisitedBefore','DOB','Nationality','HasDiet','HasMed'])form['Guest'+i+suffix]=form['Guest1'+suffix];
 form.Guest3VisitedBefore='No';form.Guest4VisitedBefore='No';
 const room={name:'Ussuri',guestCount:4};
 assert.deepEqual(evaluate(booking,room,form).outstanding.map(x=>x.field),['Guest3BedConfig','Guest4BedConfig']);
 form.Guest3BedConfig='Dedicated Day Bed (Single Bed)';form.Guest4BedConfig='Second Dedicated Day Bed (Single Bed)';
 assert.equal(evaluate(booking,room,form).status,'Complete');
});
test('N/A cannot replace essential identity, contact, travel or safety answers',()=>{
 const form=full();
 for(const key of ['PrimaryEmail','Guest1FullName','Guest1DOB','Guest1Nationality','Guest1HasMed','Guest1HasDiet','ArrivalDetails','DepartureDetails','GuestContactNumbers','TransportMethod','CheckInTime','RoomConfiguration']){
   const result=evaluate(booking,suite,{...form,[key]:key==='TransportMethod'?['N/A']:'N/A'});
   assert.ok(result.outstanding.some(x=>x.field===key),key);
 }
 for(const value of ['Not applicable','N / A','None']){
   assert.equal(evaluate(booking,suite,{...form,Guest1Nationality:value}).status,'Partial');
   assert.equal(evaluate(booking,suite,{...form,AdditionalInformation:value}).status,'Complete');
 }
 form.Guest1HasMed='Yes';form.Guest1MedicalConditions='N/A';form.Guest1HasDiet='Yes';form.Guest1DietaryRequirements='N/A';
 assert.deepEqual(evaluate(booking,suite,form).outstanding.map(x=>x.field),['Guest1DietaryRequirements','Guest1MedicalConditions']);
});

test('four guests can be adults or children in either main suite; unknown legacy types are never guessed',()=>{
 const {suiteCapacity,suiteOccupancy,occupancyLabel,bedLabel}=globalThis.KishindoCompletion;
 for(const name of ['Tibo','Ussuri']){
  const suite={name,guestCount:4,bedConfig:'King Bed',adultCount:2,childCount:2};
  const booking={guestCount:4,suites:[suite]};
  assert.equal(suiteCapacity(name),4);
  assert.equal(occupancyLabel(suiteOccupancy(booking,suite)),'2 adults + 2 children');
  assert.equal(bedLabel(booking,suite),'King Bed + 2 day beds');
  const allAdults={Guest1Type:'Adult',Guest2Type:'Adult',Guest3Type:'Adult',Guest4Type:'Adult',RoomConfiguration:'Twin Beds'};
  assert.equal(occupancyLabel(suiteOccupancy(booking,suite,allAdults)),'4 adults');
  assert.equal(bedLabel(booking,suite,allAdults),'Twin Beds + 2 day beds');
  assert.match(occupancyLabel(suiteOccupancy(booking,{name,guestCount:4})),/4 guests.*unconfirmed/);
 }
 for(const name of ['Zaria','Guide']){
  assert.equal(suiteCapacity(name),2);
  const suite={name,guestCount:2};
  const response={...full(),HasGuest3:'Yes',Guest3FullName:'Legacy guest'};
  assert.ok(evaluate(booking,suite,response).outstanding.some(x=>x.field==='guestCount'));
  assert.equal(bedLabel(booking,suite,response),'Twin Beds');
  assert.equal(response.Guest3FullName,'Legacy guest');
 }
});
test('adult or child classification is mandatory but missing types do not remove previously saved answers',()=>{
 const form=full();delete form.Guest2Type;const before=JSON.stringify(form);
 const result=evaluate(booking,suite,form);
 assert.ok(result.outstanding.some(x=>x.field==='Guest2Type'));
 assert.equal(JSON.stringify(form),before);
});
