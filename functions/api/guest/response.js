import '../../../common/completion.js';
const { evaluateSuiteCompletion, suiteCapacity } = globalThis.KishindoCompletion;
import {
  ApiError,
  assertSameOrigin,
  errorResponse,
  jsonResponse,
  parseJsonRequest,
  requireGuestSession,
  validateGuestResponse,
  saveGuestResponse
} from '../../_shared/guest.js';
import { createSupabaseAdmin } from '../../_shared/supabase.js';
import {
  NotificationDeliveryError,
  sendGuestEditNotification
} from '../../_shared/notifications.js';

export async function onRequestGet({ request, env }) {
  try {
    assertSameOrigin(request);
    const supabase = createSupabaseAdmin(env);
    const session = await requireGuestSession(request, supabase);
    const { data, error } = await supabase
      .from('responses')
      .select('response_data')
      .eq('nbid', session.nbid)
      .eq('suite', session.suite)
      .maybeSingle();
    if (error) throw error;
    const saved = data?.response_data || null;
    const completion = evaluateSuiteCompletion(session.booking,session.suiteRecord,saved);
    return jsonResponse({ response:saved ? {...saved,Status:completion.status} : null, completion });
  } catch (error) {
    return errorResponse(error, 'Guest response read');
  }
}

export async function onRequestPost({ request, env }) {
  try {
    assertSameOrigin(request);
    const supabase = createSupabaseAdmin(env);
    const session = await requireGuestSession(request, supabase);
    const data = await parseJsonRequest(request);
    const response = validateGuestResponse(data);
    const capacity=suiteCapacity(session.suite);
    const invalid=Object.entries(response).filter(([key,value])=>{
      const match=/^(?:Guest([3-4])|HasGuest([3-4]))/.exec(key);
      if(!match||Number(match[1]||match[2])<=capacity)return false;
      return key.startsWith('HasGuest')?value==='Yes':value!==null&&value!==''&&value!==undefined;
    });
    if(invalid.length){
      const {data:existing,error}=await supabase.from('responses').select('response_data').eq('nbid',session.nbid).eq('suite',session.suite).maybeSingle();
      if(error)throw error;
      if(invalid.some(([key,value])=>JSON.stringify(existing?.response_data?.[key])!==JSON.stringify(value)))
        throw new ApiError(400,'This suite accommodates no more than '+capacity+' guests. Contact Reservations if the allocation needs to change.');
    }
    // The browser cannot mark an unfinished suite complete by forging isComplete.
    const completion = evaluateSuiteCompletion(session.booking,session.suiteRecord,response);
    const isComplete = completion.status === 'Complete';
    const result = await saveGuestResponse(supabase, session, response, isComplete);
    let notificationSent = false;
    if (data.submitted === true && env.RESEND_API_KEY && env.RESEND_FROM_EMAIL) {
      try {
        await sendGuestEditNotification(env, {
          nbid: session.nbid,
          suite: session.suite,
          isComplete,
          submitted:data.submitted === true,
          updatedAt: result.updatedAt,
          staffUrl: new URL('/staff.html', request.url).href
        });
        notificationSent = true;
      } catch (error) {
        if (!(error instanceof NotificationDeliveryError)) throw error;
        console.error('[guest-api] saved guest response but could not notify Reservations', error.message);
        return jsonResponse({
          ok: true, saved: true, updatedAt:result.updatedAt, notificationSent:false, completion,
          notificationWarning: 'Your answers were saved, but the email notification to Reservations could not be delivered. You can contact the lodge if needed.'
        });
      }
    } else if (data.submitted === true) {
      console.info('[guest-api] saved guest response without email notification; Resend is not configured');
    }
    return jsonResponse({ ok: true, updatedAt: result.updatedAt, notificationSent, completion });
  } catch (error) {
    return errorResponse(error, 'Guest response save');
  }
}
