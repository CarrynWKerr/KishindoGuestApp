// Shared browser/server completion rule. No guest data is stored in this module.
(function(root) {
  'use strict';
  // Explicit non-applicability is an answer, unlike a blank or a promise to answer later.
  const isNotApplicable = value => typeof value === 'string' && /^(?:n\s*\/?\s*a|not applicable|none(?: declared)?|nil)$/i.test(value.trim());
  const realText = value => typeof value === 'string' && value.trim().length > 0 && !isNotApplicable(value) &&
    !/^(?:tbc|tbd|unknown|pending(?: submission)?|to be (?:confirmed|advised|determined)|awaiting confirmation|not (?:known|yet known|provided|yet booked)|[-—]|n\/?a|none|nil)$/i.test(value.trim());
  const explicitYesNo = value => /^(yes|no)$/i.test(String(value ?? '').trim());
  const isYes = value => /^yes$/i.test(String(value ?? '').trim());
  const isNo = value => /^no$/i.test(String(value ?? '').trim());
  const validDate = value => {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const timestamp = Date.parse(value + 'T00:00:00Z');
    return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0,10) === value;
  };
  // Schedule times are local clock times, not UTC timestamps.
  function normalizeFlightTime(value) {
    if (typeof value === 'number') {
      if (!Number.isFinite(value) || value < 0 || value >= 1) return '';
      const minutes = Math.round(value * 1440) % 1440;
      return String(Math.floor(minutes/60)).padStart(2,'0')+':'+String(minutes%60).padStart(2,'0');
    }
    const raw=String(value??'').trim();
    const match=/^(\d{1,2})[:hH.](\d{2})(?::00)?\s*(am|pm)?$/i.exec(raw);
    if(!match)return '';
    let hour=Number(match[1]);const minute=Number(match[2]),meridiem=match[3]?.toLowerCase();
    if(meridiem){if(hour<1||hour>12)return '';hour=hour%12+(meridiem==='pm'?12:0);}
    if(hour>23||minute>59)return '';
    return String(hour).padStart(2,'0')+':'+String(minute).padStart(2,'0');
  }
  const validDetail = value => realText(value) && !/^(?:none(?: declared)?|no|nil|not applicable)$/i.test(value.trim());
  const answeredText = value => validDetail(value) || isNotApplicable(value);
  const hasValue = value => Array.isArray(value) ? value.some(hasValue) :
    typeof value === 'string' ? value.trim() !== '' : value !== undefined && value !== null;
  function allocatedGuestCount(booking, suite) {
    const direct = Number(suite?.guestCount);
    if (Number.isFinite(direct) && direct > 0) return Math.ceil(direct);
    const rooms = booking?.suites || [];
    const count = Number(booking?.guestCount);
    if (rooms.length && Number.isFinite(count) && count > 0) {
      const index = rooms.findIndex(r=>r.name===suite?.name);
      return Math.max(1,Math.floor(count/rooms.length)+(index>=0&&index<count%rooms.length?1:0));
    }
    return 1;
  }
  function evaluateSuiteCompletion(booking = {}, suite = {}, response = null) {
    const form = response || {};
    const outstanding = [];
    let required = 0;
    const requireField = (field,label,section,ok,guest = null) => {
      required++;
      if (!ok) outstanding.push({field,label,section,guest});
    };
    const bookedCount = allocatedGuestCount(booking,suite);
    let declaredCount = 1;
    // Retain allocated guests even if the person filling in the form says "No"
    // to an additional guest. A stored name or explicit Yes also counts.
    for(let i=2;i<=4;i++) {
      const hasName=realText(form[`Guest${i}FullName`]) || (realText(form[`Guest${i}FirstName`]) && realText(form[`Guest${i}Surname`]));
      if (hasName || isYes(form[`HasGuest${i}`])) declaredCount=i;
    }
    const count = Math.min(4,Math.max(bookedCount,declaredCount));
    const capacity = suite.name==='Zaria'?2:suite.name==='Tibo'?3:4;
    if (bookedCount>4) requireField('guestCount','Allocated guest count exceeds the four-guest form limit; contact Reservations','sec-names',false);
    requireField('PrimaryEmail','Primary contact email','sec-welcome',
      typeof form.PrimaryEmail==='string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.PrimaryEmail.trim()));
    requireField('BookingAgency','Booking agency (or N/A)','sec-welcome',answeredText(form.BookingAgency));
    const checkInOk=validDate(form.CheckInDate) && (!validDate(booking.checkIn) || form.CheckInDate===booking.checkIn);
    const checkOutOk=validDate(form.CheckOutDate) && (!validDate(booking.checkOut) || form.CheckOutDate===booking.checkOut) &&
      (!validDate(form.CheckInDate) || form.CheckOutDate>form.CheckInDate);
    requireField('CheckInDate','Check-in date matching the reservation','sec-stay',checkInOk);
    requireField('CheckOutDate','Check-out date matching the reservation','sec-stay',checkOutOk);
    for (let i=1;i<=count;i++) {
      const field = suffix=>`Guest${i}${suffix}`;
      const label = suffix=>`Guest ${i}: ${suffix}`;
      if (i>1) requireField(`HasGuest${i}`,label('confirm guest sharing the suite'),'sec-names',isYes(form[`HasGuest${i}`]),i);
      requireField(field('FullName'),label('full name'),'sec-names',
        validDetail(form[field('FullName')]) || (validDetail(form[field('FirstName')])&&validDetail(form[field('Surname')])),i);
      requireField(field('VisitedBefore'),label('previous visit — Yes or No'),'sec-names',explicitYesNo(form[field('VisitedBefore')]),i);
      if (isYes(form[field('VisitedBefore')])) requireField(field('VisitYear'),label('year of previous visit (or N/A)'),'sec-names',answeredText(form[field('VisitYear')]),i);
      requireField(field('DOB'),label('date of birth'),'sec-dob',
        validDate(form[field('DOB')]) && form[field('DOB')]<=new Date().toISOString().slice(0,10),i);
      requireField(field('Nationality'),label('nationality'),'sec-nationality',validDetail(form[field('Nationality')]),i);
      for (const [flag,details,description,section] of [
        ['HasDiet','DietaryRequirements','dietary requirements / food allergies','sec-diet'],
        ['HasMed','MedicalConditions','medical conditions / allergies / mobility','sec-med']
      ]) {
        requireField(field(flag),label(description+' — Yes or No'),section,explicitYesNo(form[field(flag)]),i);
        if (isYes(form[field(flag)])) requireField(field(details),label(description+' details'),section,validDetail(form[field(details)]),i);
        // A contradictory No with actual medical/diet information cannot be
        // treated as complete; ask the guest to confirm the declaration.
        else if (isNo(form[field(flag)]) && validDetail(form[field(details)])) {
          requireField(field(flag)+'Conflict',label('confirm '+description+' (details conflict with No)'),section,false,i);
        }
      }
    }
    // The next occupancy question is visible only if the suite has capacity.
    if (count<capacity) requireField(`HasGuest${count+1}`,'Confirm whether another guest is sharing the suite','sec-names',isNo(form[`HasGuest${count+1}`]));
    requireField('RoomConfiguration','Primary suite bedding','sec-room',['King Bed','Twin Beds'].includes(form.RoomConfiguration));
    if(count>=3 && suite.name!=='Zaria') requireField('Guest3BedConfig','Guest 3: bed arrangement','sec-room',['Dedicated Day Bed (Single Bed)','Dedicated Day Bed (Day Lounge)'].includes(form.Guest3BedConfig),3);
    if(count>=4 && suite.name==='Ussuri') requireField('Guest4BedConfig','Guest 4: bed arrangement','sec-room',['Second Dedicated Day Bed (Single Bed)','Second Dedicated Day Bed (Day Lounge)'].includes(form.Guest4BedConfig),4);
    const reasons = Array.isArray(form.ReasonsForStay)?form.ReasonsForStay:[form.ReasonsForStay];
    const hasNA=reasons.some(isNotApplicable);
    const hasInterests=reasons.some(validDetail);
    requireField('ReasonsForStay','Reasons for stay / interests (or N/A)','sec-interests',hasNA!==hasInterests);
    requireField('ReasonsForStayOther','Other specific interests (or N/A)','sec-interests',answeredText(form.ReasonsForStayOther));
    if (reasons.includes('A special occasion or celebration')) requireField('SpecialOccasions','Celebration details','sec-celebrations',validDetail(form.SpecialOccasions));
    const transport=Array.isArray(form.TransportMethod)?form.TransportMethod:[form.TransportMethod];
    requireField('TransportMethod','Transport method','sec-transport',transport.some(validDetail));
    if(transport.includes('Self-driving')) requireField('SelfDriveDeparture','Self-driving departure city / town','sec-transport',validDetail(form.SelfDriveDeparture));
    // Older data may be per guest or legacy flight text. It counts only when
    // actual shared travel information or information for every booked guest exists.
    const travelOk = (kind,legacy) => validDetail(form[kind])||validDetail(form[legacy])||
      Array.from({length:count},(_,i)=>validDetail(form[`Guest${i+1}${kind}`])).every(Boolean);
    requireField('ArrivalDetails','Arrival information','sec-transport',travelOk('ArrivalDetails','FlightInDetails'));
    requireField('DepartureDetails','Departure information','sec-transport',travelOk('DepartureDetails','FlightOutDetails'));
    for (const [direction,label] of [['Inbound','Inbound'],['Outbound','Outbound']]) {
      const usage=form[direction+'FlightUsed'];
      requireField(direction+'FlightUsed',label+' flight — Yes or No','sec-transport',explicitYesNo(usage));
      if (isYes(usage)) {
        requireField(direction+'Airline',label+' airline / charter operator','sec-transport',validDetail(form[direction+'Airline']));
        requireField(direction+'FlightNumber',label+' flight number (or N/A)','sec-transport',answeredText(form[direction+'FlightNumber']));
        requireField(direction+'FlightTime',label+' scheduled '+(direction==='Inbound'?'arrival':'departure')+' time','sec-transport',Boolean(normalizeFlightTime(form[direction+'FlightTime'])));
      }
    }
    requireField('CheckInTime','Approximate check-in time','sec-transport',['14h00','15h00','16h00'].includes(form.CheckInTime));
    requireField('GuestContactNumbers','Guest mobile / WhatsApp numbers','sec-contacts',realText(form.GuestContactNumbers)&&/\d/.test(form.GuestContactNumbers));
    requireField('EmergencyContactDetails','Emergency contact details (or N/A)','sec-contacts',answeredText(form.EmergencyContactDetails));
    requireField('InsuranceDetails','Travel insurance details (or N/A)','sec-insurance',answeredText(form.InsuranceDetails));
    requireField('AdditionalInformation','Additional requests or notes (or N/A)','sec-final',answeredText(form.AdditionalInformation));
    requireField('HowDidYouHear','How you heard about Kishindo (or N/A)','sec-final',answeredText(form.HowDidYouHear));
    const hasSavedData=Object.entries(form).some(([key,value])=>!['nbid','suite','Status','updatedAt'].includes(key)&&hasValue(value));
    return {status:outstanding.length===0?'Complete':hasSavedData?'Partial':'Pending',outstanding,required,completed:required-outstanding.length,guestCount:count,bookedCount};
  }
  root.KishindoCompletion = Object.freeze({evaluateSuiteCompletion,allocatedGuestCount,normalizeFlightTime});
})(typeof window !== 'undefined' ? window : globalThis);
