import '../../../common/completion.js';
const {suiteCapacity,evaluateSuiteCompletion}=globalThis.KishindoCompletion;
import { ApiError, assertSameOrigin, jsonResponse, parseJsonRequest } from '../../_shared/guest.js';
import { requireStaff, requireAdmin } from '../../_shared/supabase.js';

const isObject = value => value && typeof value === 'object' && !Array.isArray(value);
const nbidOf = booking => typeof booking?.nbid === 'string' ? booking.nbid.trim() : '';
const cancelled = booking => /cancel/i.test(String(booking?.stage || ''));
const importHistory = booking => JSON.stringify((Array.isArray(booking?.auditLog) ? booking.auditLog : []).filter(entry => /nightsbridge|import/i.test(String(entry?.action || ''))));
const assertBooking = booking => {
  if (!isObject(booking) || !nbidOf(booking) || nbidOf(booking) !== booking.nbid ||
      !Array.isArray(booking.suites)) throw new ApiError(400,'A valid reservation with NBID and suites is required.');
};
function assertOccupancy(booking,previous=null) {
  for(const suite of booking.suites){
    const old=previous?.suites?.find(item=>item.name===suite.name);
    const count=suite.guestCount;
    if(count!==undefined&&(!Number.isInteger(count)||count<1||count>suiteCapacity(suite.name))&&count!==old?.guestCount)
      throw new ApiError(400,'Guest count exceeds capacity for '+suite.name+'.');
    const a=suite.adultCount,c=suite.childCount;
    if((a!==undefined||c!==undefined)&&(!Number.isInteger(a)||!Number.isInteger(c)||a<0||c<0||a+c!==count))
      throw new ApiError(400,'Adult and child counts must match the allocated guest count for '+suite.name+'.');
  }
}
function importPermission(staffUser) {
  if (staffUser.role !== 'admin') throw new ApiError(403,'NightsBridge imports are restricted to Administrators only.');
}
function requireVersion(version) {
  if (typeof version !== 'string' || !version || !Number.isFinite(Date.parse(version))) throw new ApiError(400,'Missing or invalid record version. Refresh and retry.');
}
function dbError(error) {
  const code = typeof error?.code === 'string' && /^[a-zA-Z0-9_]{1,40}$/.test(error.code) ? error.code : '';
  if (code === '23505') throw new ApiError(409,'A reservation, suite PIN or guest response already exists. Refresh and retry.');
  if (code === '42501') throw new ApiError(403,'The database denied this operation. Check staff permissions.');
  if (code === '22007' || code === '22008') throw new ApiError(400,'A reservation date is invalid. Review the selected date columns.');
  console.error('[reservations] database failure', code || 'unknown');
  throw new ApiError(503,'Database operation failed'+(code?' (code '+code+')':'')+'. Refresh before retrying.');
}
function errorResponse(error) {
  if (error instanceof ApiError) return jsonResponse({error:error.message},error.status);
  console.error('[reservations] unexpected failure',error?.code || error?.name || 'unknown');
  return jsonResponse({error:'The reservation service is temporarily unavailable. Refresh before retrying.'},503);
}
export async function onRequestGet({request,env}){
  try {
    assertSameOrigin(request);
    await requireAdmin(request,env);
    return jsonResponse({ok:true});
  } catch(error){return errorResponse(error);}
}
export async function onRequestPost({request,env}){
  try{
    assertSameOrigin(request);
    const {client,staffUser} = await requireStaff(request,env);
    const input=await parseJsonRequest(request);
    if(!isObject(input))throw new ApiError(400,'A reservation operation is required.');
    const {action}=input;
    if(action==='save-booking'){
      const booking=input.booking;
      assertBooking(booking);
      const oldNbid=typeof input.oldNbid==='string'?input.oldNbid:booking.nbid;
      const {data:old,error:readError}=await client.from('bookings').select('booking_data,updated_at').eq('nbid',oldNbid).maybeSingle();
      if(readError)dbError(readError);
      if(staffUser.role!=='admin'){
        if(cancelled(booking)!==cancelled(old?.booking_data))throw new ApiError(403,'Cancelling or restoring reservations is restricted to Administrators only.');
        if((booking.importedBy??null)!==(old?.booking_data?.importedBy??null)||importHistory(booking)!==importHistory(old?.booking_data))
          throw new ApiError(403,'NightsBridge imports are restricted to Administrators only.');
      }
      assertOccupancy(booking,old?.booking_data);
      if(!old){
        if(oldNbid!==booking.nbid)throw new ApiError(409,'The original reservation no longer exists.');
        const {error}=await client.from('bookings').insert({nbid:booking.nbid,booking_data:booking});
        if(error)dbError(error);
      }else{
        const {data,error}=await client.from('bookings').update({nbid:booking.nbid,booking_data:booking})
          .eq('nbid',oldNbid).eq('updated_at',old.updated_at).select('nbid').maybeSingle();
        if(error)dbError(error);
        if(!data)throw new ApiError(409,'The reservation changed while editing. Refresh and retry.');
      }
      return jsonResponse({ok:true});
    }
    if(action==='edit-response'){
      if(staffUser.role!=='admin')throw new ApiError(403,'Only Administrators can edit guest information.');
      const {nbid,suite,patch,version}=input;
      if(typeof nbid!=='string'||!nbid||typeof suite!=='string'||!suite||!isObject(patch)||!Object.keys(patch).length)throw new ApiError(400,'A valid suite and changed guest fields are required.');
      if(version!==null)requireVersion(version);
      const {data:bookingRow,error:bookingError}=await client.from('bookings').select('booking_data').eq('nbid',nbid).maybeSingle();
      if(bookingError)dbError(bookingError);
      const booking=bookingRow?.booking_data,suiteRecord=booking?.suites?.find(s=>s.name===suite);
      if(!suiteRecord||cancelled(booking))throw new ApiError(409,'The suite is no longer active.');
      const shared=/^(PrimaryEmail|BookingAgency|CheckInDate|CheckOutDate|RoomConfiguration|ReasonsForStay|ReasonsForStayOther|SpecialOccasions|TransportMethod|SelfDriveDeparture|ArrivalDetails|DepartureDetails|(?:Inbound|Outbound)(?:FlightUsed|Airline|FlightNumber|FlightTime)|CheckInTime|GuestContactNumbers|EmergencyContactDetails|InsuranceDetails|AdditionalInformation|HowDidYouHear)$/;
      for(const [key,value] of Object.entries(patch)){
        const guest=/^(?:Guest([1-4])(?:FullName|Prefix|FirstName|Surname|Type|VisitedBefore|VisitYear|DOB|Nationality|HasDiet|DietaryRequirements|HasMed|MedicalConditions|BedConfig|ArrivalDetails|DepartureDetails|InsuranceDetails|CustomerNumber)|HasGuest([2-4]))$/.exec(key);
        if((!shared.test(key)&&!guest)||(guest&&Number(guest[1]||guest[2])>suiteCapacity(suite)))throw new ApiError(400,'Invalid field for the allocated suite.');
        const multi=['ReasonsForStay','TransportMethod'].includes(key);
        if(multi?(!Array.isArray(value)||value.length>100||value.some(v=>typeof v!=='string'||v.length>5000)):(typeof value!=='string'||value.length>20000))throw new ApiError(400,'Invalid guest answer.');
      }
      const {data:current,error:readError}=await client.from('responses').select('response_data,updated_at').eq('nbid',nbid).eq('suite',suite).maybeSingle();
      if(readError)dbError(readError);
      if((current?.updated_at??null)!==version)throw new ApiError(409,'Guest answers changed while editing. Close and reopen the editor, then retry.');
      const merged={...(current?.response_data||{}),...patch};
      const completion=evaluateSuiteCompletion(booking,suiteRecord,merged),status=completion.status==='Complete'?'Complete':'Partial',updatedAt=new Date().toISOString();
      const row={nbid,suite,status,updated_at:updatedAt,response_data:{...merged,nbid,suite,Status:status,updatedAt}};
      const base=client.from('responses'),query=version===null?base.insert(row):base.update(row).eq('nbid',nbid).eq('suite',suite).eq('updated_at',version);
      const {data,error}=await query.select('updated_at').maybeSingle();
      if(error)dbError(error);
      if(!data)throw new ApiError(409,'Guest answers changed while editing. Close and reopen the editor, then retry.');
      return jsonResponse({updatedAt:data.updated_at,completion});
    }
    importPermission(staffUser);
    if(action==='import-insert'){
      const {bookings}=input;
      if(!Array.isArray(bookings)||!bookings.length||bookings.length>40)throw new ApiError(400,'Import a batch of 1 to 40 reservations.');
      bookings.forEach(booking=>{assertBooking(booking);assertOccupancy(booking);});
      const {data,error}=await client.from('bookings').insert(bookings.map(b=>({nbid:b.nbid,booking_data:b}))).select('nbid,updated_at');
      if(error)dbError(error);
      if(data?.length!==bookings.length)throw new ApiError(409,'Could not verify every new booking. Retry the import.');
      return jsonResponse({rows:data});
    }
    if(action==='import-booking'){
      const {booking,version}=input;assertBooking(booking);requireVersion(version);
      const {data,error}=await client.from('bookings').update({booking_data:booking})
        .eq('nbid',booking.nbid).eq('updated_at',version).select('updated_at').maybeSingle();
      if(error)dbError(error);
      if(!data)throw new ApiError(409,'A reservation changed during import. Retry to fill any fields that are still blank.');
      return jsonResponse({updatedAt:data.updated_at});
    }
    if(action==='import-response'){
      const {nbid,suite,response,version,isComplete}=input;
      if(typeof nbid!=='string'||!nbid||typeof suite!=='string'||!suite||!isObject(response))throw new ApiError(400,'A valid suite and guest response are required.');
      if(version!==null)requireVersion(version);
      const updatedAt=new Date().toISOString(),status=isComplete===true?'Complete':'Partial';
      const row={nbid,suite,status,updated_at:updatedAt,response_data:{...response,nbid,suite,Status:status,updatedAt}};
      const base=client.from('responses');
      const query=version===null?base.insert(row):base.update(row).eq('nbid',nbid).eq('suite',suite).eq('updated_at',version);
      const {data,error}=await query.select('updated_at').maybeSingle();
      if(error)dbError(error);
      if(!data)throw new ApiError(409,'A guest updated their form during import. Retry to fill remaining blank fields.');
      return jsonResponse({updatedAt:data.updated_at});
    }
    throw new ApiError(400,'Unknown reservation operation.');
  }catch(error){return errorResponse(error);}
}
