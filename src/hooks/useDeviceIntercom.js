import { useCallback, useEffect, useRef, useState } from 'react';
import { supabaseCloud } from '../config/supabaseCloud';
import { getCatchupFilter, getInitialCursor, getMessageCursor, INTERCOM_HISTORY_LIMIT, mergeMessages, validateMessage } from '../utils/intercomModel';
import { buildPushRow, describePushRegistrationFailure, isRlsError, registerPushSubscription, PUSH_TABLE } from '../utils/intercomPush';

const READS_TABLE = 'device_message_reads';
const CLEAR_RPC = 'intercom_clear_conversation';
const DELETE_RPC = 'intercom_delete_messages';
const EDIT_RPC = 'intercom_edit_message';
const RETENTION_MS = 24 * 60 * 60 * 1000;
const DEFAULT_VAPID_PUBLIC_KEY = 'BKP1Pkm0qyReec6qaCLfgJJuJ5WXQ-VswT-GZ8MNVAsic99mmSTIBxkM8Al_kqUu6ig_IHuQzwNeQz4A_ex_-gk';
const PUSH_PUBLIC_KEY = import.meta.env.VITE_INTERCOM_VAPID_PUBLIC_KEY || DEFAULT_VAPID_PUBLIC_KEY;

function pushSupported() {
    return typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

function fromBase64Url(value) {
    const padding = '='.repeat((4 - (value.length % 4)) % 4);
    const base64 = (value + padding).replace(/-/g, '+').replace(/_/g, '/');
    const rawData = window.atob(base64);
    const outputArray = new Uint8Array(rawData.length);
    for (let i = 0; i < rawData.length; ++i) {
        outputArray[i] = rawData.charCodeAt(i);
    }
    return outputArray;
}

export function useDeviceIntercom({ primaryDeviceId, deviceId, senderRole, senderName, onOpenPush, onIncomingMessage }) {
    const [messages, setMessages] = useState([]);
    const [, setReadCursor] = useState(null);
    const [unreadCount, setUnreadCount] = useState(0);
    const [loading, setLoading] = useState(Boolean(primaryDeviceId && deviceId));
    const [sending, setSending] = useState(false);
    const [failedMessages, setFailedMessages] = useState([]);
    const [error, setError] = useState('');
    const [pushState, setPushState] = useState('unsupported');
    const [pushBusy, setPushBusy] = useState(false);
    const messagesRef = useRef([]);
    const scopeRef = useRef('');
    const initializedRef = useRef('');
    const readCursorRef = useRef(null);
    const readWriteTimerRef = useRef(null);
    const sendInFlightRef = useRef(false);

    const setMergedMessages = useCallback(rows => {
        const merged = mergeMessages(messagesRef.current, rows);
        messagesRef.current = merged;
        setMessages(merged);
    }, []);

    const fetchLatest = useCallback(async ({ initial = false } = {}) => {
        if (!supabaseCloud || !primaryDeviceId || !deviceId) return [];
        const cursor = initial ? null : getInitialCursor(messagesRef.current);
        const incremental = !initial && Boolean(cursor);
        const rows = [];
        let next = cursor;
        let first = true;
        while (first || (incremental && next)) {
            let query = supabaseCloud.from('device_messages')
                .select('id,primary_device_id,sender_device_id,sender_role,sender_name,message,created_at,edited_at')
                .eq('primary_device_id', primaryDeviceId)
                .order('created_at', { ascending: incremental })
                .order('id', { ascending: incremental })
                .limit(INTERCOM_HISTORY_LIMIT);
            // Retención de 24 h: la purga del servidor corre cada hora, así que el cliente
            // tampoco muestra mensajes más antiguos en la carga inicial.
            if (!incremental) query = query.gte('created_at', new Date(Date.now() - RETENTION_MS).toISOString());
            if (incremental && next) query = query.or(getCatchupFilter(next));
            const { data, error: queryError } = await query;
            if (queryError) throw queryError;
            const page = data || [];
            rows.push(...page);
            first = false;
            if (!incremental || page.length < INTERCOM_HISTORY_LIMIT) break;
            next = getMessageCursor(page[page.length - 1]);
        }
        const ordered = incremental ? rows : rows.reverse();
        setMergedMessages(ordered);
        if (initial && ordered.length === 0) messagesRef.current = [];
        return ordered;
    }, [deviceId, primaryDeviceId, setMergedMessages]);

    const fetchReadCursor = useCallback(async () => {
        if (!supabaseCloud || !primaryDeviceId || !deviceId) return null;
        const { data, error: readError } = await supabaseCloud.from(READS_TABLE)
            .select('last_read_at,last_read_message_id')
            .eq('primary_device_id', primaryDeviceId)
            .eq('reader_device_id', deviceId)
            .maybeSingle();
        if (readError) throw readError;
        const cursor = data?.last_read_at && data?.last_read_message_id
            ? { created_at: data.last_read_at, id: data.last_read_message_id }
            : null;
        readCursorRef.current = cursor;
        setReadCursor(cursor);
        return cursor;
    }, [deviceId, primaryDeviceId]);

    const fetchUnreadCount = useCallback(async (cursor = readCursorRef.current) => {
        if (!supabaseCloud || !primaryDeviceId || !deviceId) return;
        let query = supabaseCloud.from('device_messages').select('id', { count: 'exact', head: true })
            .eq('primary_device_id', primaryDeviceId).neq('sender_device_id', deviceId);
        if (cursor) query = query.or(getCatchupFilter(cursor));
        const { count, error: unreadError } = await query;
        if (unreadError) {
            if (unreadError.code === '42501' || unreadError.status === 401 || unreadError.status === 403) {
                setError('Este dispositivo ya no pertenece a un vínculo activo. Vuelve a emparejarlo para acceder al chat.');
            }
            throw unreadError;
        }
        setUnreadCount(count || 0);
    }, [deviceId, primaryDeviceId]);

    const persistReadCursor = useCallback(async cursor => {
        if (!cursor || !supabaseCloud || !primaryDeviceId || !deviceId) return;
        const { error: writeError } = await supabaseCloud.from(READS_TABLE).upsert({
            primary_device_id: primaryDeviceId,
            reader_device_id: deviceId,
            last_read_at: cursor.created_at,
            last_read_message_id: cursor.id,
            updated_at: new Date().toISOString(),
        }, { onConflict: 'primary_device_id,reader_device_id' });
        if (writeError?.code === '42501' || writeError?.status === 401 || writeError?.status === 403) {
            throw new Error('Este dispositivo ya no pertenece a un vínculo activo.');
        }
        if (writeError) throw writeError;
        readCursorRef.current = cursor;
        setReadCursor(cursor);
        // Leído en la app: cerrar la notificación agrupada para que el contador
        // "N mensajes nuevos" vuelva a empezar desde cero.
        navigator.serviceWorker?.getRegistration?.()
            .then(registration => registration?.getNotifications?.({ tag: `intercom-${primaryDeviceId}` }))
            .then(notifications => notifications?.forEach(notification => notification.close()))
            .catch(() => {});
        await fetchUnreadCount(cursor);
    }, [deviceId, fetchUnreadCount, primaryDeviceId]);

    const markRead = useCallback(() => {
        const cursor = getInitialCursor(messagesRef.current);
        if (!cursor) return;
        clearTimeout(readWriteTimerRef.current);
        readWriteTimerRef.current = setTimeout(() => {
            persistReadCursor(cursor).catch(readError => console.warn('[Intercom] No se pudo guardar lectura:', readError.message));
        }, 350);
    }, [persistReadCursor]);

    const markMessageRead = useCallback(messageId => {
        const message = messagesRef.current.find(item => item.id === messageId);
        const cursor = getMessageCursor(message);
        if (!cursor) return;
        clearTimeout(readWriteTimerRef.current);
        readWriteTimerRef.current = setTimeout(() => {
            persistReadCursor(cursor).catch(readError => console.warn('[Intercom] No se pudo guardar lectura:', readError.message));
        }, 350);
    }, [persistReadCursor]);

    const markMessagesReadThrough = useCallback(messageId => {
        const target = messagesRef.current.find(item => item.id === messageId);
        if (!target) return;
        const nextUnread = messagesRef.current.find(item => getMessageCursor(item)
            && (item.created_at > target.created_at || (item.created_at === target.created_at && item.id > target.id)));
        if (!nextUnread) {
            markRead();
            return;
        }
        const previous = messagesRef.current.filter(item => item.created_at < nextUnread.created_at
            || (item.created_at === nextUnread.created_at && item.id < nextUnread.id));
        const cursor = getInitialCursor(previous);
        if (!cursor) return;
        clearTimeout(readWriteTimerRef.current);
        readWriteTimerRef.current = setTimeout(() => {
            persistReadCursor(cursor).catch(readError => console.warn('[Intercom] No se pudo guardar lectura:', readError.message));
        }, 350);
    }, [markRead, persistReadCursor]);

    const refresh = useCallback(async () => {
        await fetchLatest();
        await fetchUnreadCount();
    }, [fetchLatest, fetchUnreadCount]);

    // Recarga completa (botón de sincronizar): vuelve a leer las últimas 24 h y
    // reemplaza las copias en memoria, p. ej. para ver nombres de remitente
    // actualizados al renombrar un dispositivo. `refresh` sigue siendo incremental
    // para no aumentar el consumo en los refrescos automáticos.
    const reload = useCallback(async () => {
        await fetchLatest({ initial: true });
        await fetchUnreadCount();
    }, [fetchLatest, fetchUnreadCount]);

    const clearConversation = useCallback(async () => {
        if (!supabaseCloud || !primaryDeviceId || !deviceId) throw new Error('Sin conexión con el servidor del chat.');
        const hadCloudMessages = messagesRef.current.some(m => !failedMessages.some(f => f.id === m.id));
        const { data: deletedCount, error: clearError } = await supabaseCloud.rpc(CLEAR_RPC, {
            p_primary: primaryDeviceId,
            p_device: deviceId,
        });
        if (isRlsError(clearError)) {
            throw new Error('Este dispositivo ya no pertenece a un vínculo activo.');
        }
        if (clearError) throw clearError;
        if (hadCloudMessages && typeof deletedCount === 'number' && deletedCount === 0) {
            throw new Error('No se pudieron borrar los mensajes en el servidor. Actualiza el chat e intenta de nuevo.');
        }
        clearTimeout(readWriteTimerRef.current);
        messagesRef.current = [];
        readCursorRef.current = null;
        setMessages([]);
        setReadCursor(null);
        setUnreadCount(0);
        setFailedMessages([]);
        setError('');
    }, [deviceId, failedMessages, primaryDeviceId]);

    const deleteMessages = useCallback(async messageIds => {
        if (!messageIds?.length) return;

        // Los mensajes en delivery_state:'failed' sólo existen en estado local (el INSERT falló).
        const failedIds = messageIds.filter(id => failedMessages.some(m => m.id === id));
        const cloudIds = messageIds.filter(id => !failedIds.includes(id));

        // 1. Borrar fallidos localmente de inmediato
        if (failedIds.length) {
            setFailedMessages(prev => prev.filter(m => !failedIds.includes(m.id)));
            messagesRef.current = messagesRef.current.filter(m => !failedIds.includes(m.id));
            setMessages([...messagesRef.current]);
        }

        // 2. Borrar en la nube los que sí están en BD
        if (cloudIds.length) {
            if (!supabaseCloud || !primaryDeviceId || !deviceId) {
                throw new Error('Sin conexión con el servidor del chat.');
            }
            const { data: deletedCount, error: deleteError } = await supabaseCloud.rpc(DELETE_RPC, {
                p_primary: primaryDeviceId,
                p_device: deviceId,
                p_message_ids: cloudIds,
            });
            if (isRlsError(deleteError)) {
                throw new Error('Este dispositivo ya no pertenece a un vínculo activo.');
            }
            if (deleteError) {
                if (deleteError.code === 'PGRST202' || deleteError.message?.includes('schema cache')) {
                    throw new Error('El servidor del chat todavía no tiene habilitado el borrado de mensajes.');
                }
                throw deleteError;
            }
            if (typeof deletedCount === 'number' && deletedCount === 0) {
                throw new Error('No se pudieron eliminar los mensajes en el servidor. Actualiza el chat e intenta de nuevo.');
            }
            // Actualizar estado local inmediatamente
            messagesRef.current = messagesRef.current.filter(m => !cloudIds.includes(m.id));
            setMessages([...messagesRef.current]);
        }

        // 3. Si el cursor de lectura apuntaba a un mensaje borrado, recalcular
        const cursor = readCursorRef.current;
        if (cursor && messageIds.includes(cursor.id)) {
            const newCursor = getInitialCursor(messagesRef.current);
            readCursorRef.current = newCursor;
            setReadCursor(newCursor);
        }

        await fetchUnreadCount();
    }, [deviceId, failedMessages, fetchUnreadCount, primaryDeviceId]);

    useEffect(() => {
        if (!supabaseCloud || !primaryDeviceId || !deviceId) {
            setLoading(false);
            setError(!supabaseCloud ? 'El servidor del chat no está configurado.' : 'Falta el vínculo con una caja.');
            return undefined;
        }
        const scope = `${primaryDeviceId}:${deviceId}`;
        if (scopeRef.current !== scope) {
            scopeRef.current = scope;
            initializedRef.current = '';
            messagesRef.current = [];
            readCursorRef.current = null;
            setMessages([]);
            setReadCursor(null);
            setUnreadCount(0);
            setLoading(true);
            setError('');
        }
        let disposed = false;
        const channel = supabaseCloud.channel(`device-messages:${primaryDeviceId}:${deviceId}`)
            .on('postgres_changes', {
                event: 'INSERT', schema: 'public', table: 'device_messages',
                filter: `primary_device_id=eq.${primaryDeviceId}`,
            }, payload => {
                if (disposed) return;
                const row = payload.new;
                if (row?.primary_device_id !== primaryDeviceId) return;
                const isNew = !messagesRef.current.some(message => message.id === row.id);
                setMergedMessages([row]);
                if (isNew && row.sender_device_id !== deviceId) {
                    setUnreadCount(value => value + 1);
                    onIncomingMessage?.(row);
                    const isApprovalRequest = String(row.sender_name || '').includes('Aprobación Descuento')
                        || String(row.message || '').startsWith('🔐');
                    const isDiscountAlert = !isApprovalRequest && (
                        String(row.sender_name || '').includes('Descuento')
                        || String(row.message || '').startsWith('🏷️')
                    );
                    if (isApprovalRequest && typeof window !== 'undefined') {
                        window.dispatchEvent(new CustomEvent('dj_discount_approval_requested', { detail: row }));
                    }
                    if (isDiscountAlert && typeof window !== 'undefined') {
                        window.dispatchEvent(new CustomEvent('dj_discount_alert_received', { detail: row }));
                    }
                }
            })
            .on('postgres_changes', {
                event: 'UPDATE', schema: 'public', table: 'device_messages',
                filter: `primary_device_id=eq.${primaryDeviceId}`,
            }, payload => {
                // rename_monitor actualiza sender_name de mensajes ya enviados:
                // reemplazar sólo los que ya están en pantalla (no agrega nuevos).
                if (disposed) return;
                const row = payload.new;
                if (row?.primary_device_id !== primaryDeviceId) return;
                const current = messagesRef.current.find(message => message.id === row.id);
                if (current) setMergedMessages([{ ...current, ...row }]);
            })
            .on('postgres_changes', {
                event: 'DELETE', schema: 'public', table: 'device_messages',
            }, payload => {
                if (disposed) return;
                const deletedId = payload.old?.id;
                if (!deletedId) return;
                const hadMessage = messagesRef.current.some(message => message.id === deletedId);
                if (hadMessage) {
                    messagesRef.current = messagesRef.current.filter(message => message.id !== deletedId);
                    setMessages([...messagesRef.current]);
                    fetchUnreadCount().catch(() => {});
                }
            })
            .subscribe(status => {
                if (disposed) return;
                if (status === 'SUBSCRIBED') {
                    const initial = initializedRef.current !== scope;
                    initializedRef.current = scope;
                    const task = initial
                        ? Promise.all([fetchReadCursor(), fetchLatest({ initial: true })]).then(([cursor]) => fetchUnreadCount(cursor))
                        : refresh();
                    task.catch(loadError => setError(loadError.message || 'No se pudo sincronizar el chat.'))
                        .finally(() => { if (initial && scopeRef.current === scope) setLoading(false); });
                } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
                    setError('Se perdió la conexión del chat; se recuperarán los mensajes al reconectar.');
                }
            });
        const onVisible = () => {
            if (document.visibilityState === 'visible') refresh().catch(loadError => setError(loadError.message || 'No se pudo recuperar el chat.'));
        };
        const onWorkerMessage = event => {
            if (event.data?.primaryDeviceId !== primaryDeviceId) return;
            if (event.data?.type === 'INTERCOM_PUSH') refresh().catch(loadError => setError(loadError.message || 'No se pudo recuperar el chat.'));
            if (event.data?.type === 'INTERCOM_OPEN') onOpenPush?.();
        };
        document.addEventListener('visibilitychange', onVisible);
        navigator.serviceWorker?.addEventListener('message', onWorkerMessage);
        return () => {
            disposed = true;
            if (scopeRef.current === scope) scopeRef.current = '';
            document.removeEventListener('visibilitychange', onVisible);
            navigator.serviceWorker?.removeEventListener('message', onWorkerMessage);
            clearTimeout(readWriteTimerRef.current);
            supabaseCloud.removeChannel(channel);
        };
    }, [deviceId, fetchLatest, fetchReadCursor, fetchUnreadCount, onIncomingMessage, onOpenPush, persistReadCursor, primaryDeviceId, refresh, setMergedMessages]);

    const persistMessage = useCallback(async row => {
        if (sendInFlightRef.current) throw new Error('Ya se está enviando un mensaje.');
        sendInFlightRef.current = true;
        setSending(true);
        setError('');
        setFailedMessages(previous => previous.filter(message => message.id !== row.id));
        setMergedMessages([{ ...row, delivery_state: 'sending' }]);
        try {
            const { data, error: insertError } = await supabaseCloud.from('device_messages')
                .insert({
                    id: row.id, primary_device_id: row.primary_device_id,
                    sender_device_id: row.sender_device_id, sender_role: row.sender_role,
                    sender_name: row.sender_name, message: row.message,
                })
                .select('id,primary_device_id,sender_device_id,sender_role,sender_name,message,created_at,edited_at')
                .single();
            if (insertError) {
                if (insertError.code === '42501' || insertError.status === 401 || insertError.status === 403) {
                    throw new Error('Este dispositivo ya no pertenece a un vínculo activo. Vuelve a emparejarlo antes de usar el chat.');
                }
                if (insertError.code !== '23505') throw insertError;
                const { data: existing, error: lookupError } = await supabaseCloud.from('device_messages')
                    .select('id,primary_device_id,sender_device_id,sender_role,sender_name,message,created_at,edited_at')
                    .eq('id', row.id).single();
                if (lookupError) throw lookupError;
                if (existing.primary_device_id !== row.primary_device_id
                    || existing.sender_device_id !== row.sender_device_id
                    || existing.sender_role !== row.sender_role
                    || existing.sender_name !== row.sender_name
                    || existing.message !== row.message) {
                    throw new Error('El identificador del envío ya existe con otro contenido.');
                }
                setMergedMessages([existing]);
                return existing;
            }
            setMergedMessages([data]);
            return data;
        } catch (sendError) {
            const failed = { ...row, delivery_state: 'failed' };
            setMergedMessages([failed]);
            setFailedMessages(previous => [...previous.filter(message => message.id !== failed.id), failed]);
            setError(sendError.message || 'No se pudo enviar el mensaje.');
            throw sendError;
        } finally {
            sendInFlightRef.current = false;
            setSending(false);
        }
    }, [setMergedMessages]);

    const sendMessage = useCallback(async rawMessage => {
        const validation = validateMessage(rawMessage);
        if (!validation.valid) throw new Error(validation.reason);
        if (!supabaseCloud || !primaryDeviceId || !deviceId) throw new Error('No hay conexión con el chat de Supabase.');
        return persistMessage({
            id: crypto.randomUUID(), primary_device_id: primaryDeviceId,
            sender_device_id: deviceId, sender_role: senderRole,
            sender_name: String(senderName || (senderRole === 'pos' ? 'Caja' : 'Supervisor')).slice(0, 80),
            message: validation.message, created_at: new Date().toISOString(),
        });
    }, [deviceId, persistMessage, primaryDeviceId, senderName, senderRole]);

    // Editar un mensaje propio (≤ 15 min). El servidor valida dueño y ventana; los
    // demás equipos reciben el cambio por Realtime (UPDATE). No genera push.
    const editMessage = useCallback(async (messageId, rawMessage) => {
        const validation = validateMessage(rawMessage);
        if (!validation.valid) throw new Error(validation.reason);
        if (!supabaseCloud || !primaryDeviceId || !deviceId) throw new Error('No hay conexión con el chat de Supabase.');
        const current = messagesRef.current.find(message => message.id === messageId);
        if (!current) throw new Error('El mensaje ya no existe.');
        if (current.message === validation.message) return current;
        const { data, error: editError } = await supabaseCloud.rpc(EDIT_RPC, {
            p_primary: primaryDeviceId,
            p_device: deviceId,
            p_message_id: messageId,
            p_message: validation.message,
        });
        if (editError) {
            const text = String(editError.message || '');
            if (editError.code === 'PGRST202' || text.includes('schema cache')) {
                throw new Error('Falta ejecutar el script SQL en Supabase para habilitar la edición de mensajes.');
            }
            if (text.includes('window_expired')) throw new Error('Solo puedes editar un mensaje durante 15 minutos después de enviarlo.');
            if (text.includes('not_owner')) throw new Error('Solo puedes editar tus propios mensajes.');
            if (text.includes('not_found')) throw new Error('El mensaje ya no existe.');
            if (isRlsError(editError)) throw new Error('Este dispositivo ya no pertenece a un vínculo activo.');
            throw editError;
        }
        const updated = Array.isArray(data) ? data[0] : data;
        if (updated?.id) setMergedMessages([{ ...current, ...updated }]);
        return updated;
    }, [deviceId, primaryDeviceId, setMergedMessages]);

    const retryMessage = useCallback(messageId => {
        const row = failedMessages.find(message => message.id === messageId);
        if (!row) return Promise.reject(new Error('El mensaje pendiente ya no existe.'));
        return persistMessage(row);
    }, [failedMessages, persistMessage]);

    const enablePush = useCallback(async () => {
        if (!pushSupported()) {
            setPushState('unsupported');
            setError('Tu navegador no soporta notificaciones Push en este dispositivo.');
            return false;
        }
        if (!PUSH_PUBLIC_KEY) {
            setPushState('unconfigured');
            setError('Falta la clave VAPID pública.');
            return false;
        }
        if (!supabaseCloud || !primaryDeviceId || !deviceId) {
            setError('Falta vincular este dispositivo a una caja antes de activar Push.');
            return false;
        }
        setPushBusy(true);
        setError('');
        try {
            let permission = typeof Notification !== 'undefined' ? Notification.permission : 'default';
            if (permission !== 'granted') {
                try {
                    const req = Notification.requestPermission();
                    if (req && typeof req.then === 'function') {
                        permission = await req;
                    } else {
                        permission = await new Promise(resolve => Notification.requestPermission(resolve));
                    }
                } catch {
                    permission = typeof Notification !== 'undefined' ? Notification.permission : 'default';
                }
            }
            if (permission !== 'granted') {
                setPushState('denied');
                setError('Permiso denegado. Toca el candado o configuración del sitio en el navegador para permitir.');
                return false;
            }

            let registration = await Promise.race([
                navigator.serviceWorker.ready,
                new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 4000))
            ]).catch(() => null);

            if (!registration || !registration.active) {
                const swReg = await navigator.serviceWorker.register('/sw.js').catch(() => null);
                if (!swReg) {
                    await navigator.serviceWorker.register('/intercom-push-sw.js').catch(() => null);
                }
                registration = await Promise.race([
                    navigator.serviceWorker.ready,
                    new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 4000))
                ]).catch(() => null);
            }
            if (!registration) {
                registration = await navigator.serviceWorker.getRegistration().catch(() => null);
            }
            if (!registration?.pushManager) {
                throw new Error('El servicio de notificaciones Push (ServiceWorker) no está disponible en este entorno.');
            }

            let subscription = await registration.pushManager.getSubscription().catch(() => null);
            const keyArray = fromBase64Url(PUSH_PUBLIC_KEY);
            // Una suscripción creada con otra clave VAPID "existe" pero el push service
            // rechaza cada envío (403): se ve "activada" y nunca llega nada. Renovarla.
            const currentKey = subscription?.options?.applicationServerKey;
            if (subscription && currentKey) {
                const a = new Uint8Array(currentKey);
                const sameKey = a.length === keyArray.length && a.every((v, i) => v === keyArray[i]);
                if (!sameKey) {
                    await subscription.unsubscribe().catch(() => null);
                    subscription = null;
                }
            }
            if (!subscription) {
                try {
                    subscription = await registration.pushManager.subscribe({
                        userVisibleOnly: true,
                        applicationServerKey: keyArray,
                    });
                } catch (subErr) {
                    console.warn('[Intercom] pushManager.subscribe falló; se comprobará si la suscripción se completó antes del error:', subErr);
                    // Algunos navegadores pueden completar la suscripción y luego rechazar la promesa.
                    // Reutiliza ese resultado si existe; no la canceles ni repitas subscribe a ciegas.
                    subscription = await registration.pushManager.getSubscription().catch(() => null);
                    if (!subscription) throw subErr;
                }
            }
            const row = buildPushRow({
                primaryDeviceId,
                deviceId,
                subscriptionJson: subscription.toJSON(),
            });
            // El upsert puede chocar con `device_push_subscriptions_endpoint_key` cuando
            // este navegador ya estaba registrado con OTRA identidad de dispositivo;
            // `registerPushSubscription` libera el endpoint antes de reintentar.
            const pushRegistration = await registerPushSubscription({ client: supabaseCloud, row });
            if (!pushRegistration.ok) {
                console.error('[Intercom] No se pudo registrar la suscripción Push:', pushRegistration.path, pushRegistration.error);
                setPushState('error');
                setError(describePushRegistrationFailure(pushRegistration));
                return false;
            }
            setPushState('active');
            return true;
        } catch (pushError) {
            console.error('[Intercom] Error en enablePush:', pushError);
            const msg = pushError.message || 'No se pudieron activar las notificaciones.';
            if (/push service error|registration failed/i.test(msg)) {
                setError('El navegador no pudo crear la suscripción Push. El servicio puede estar temporalmente inaccesible o bloqueado por la red. Comprueba la conexión o VPN y vuelve a intentarlo más tarde.');
            } else {
                setError(msg);
            }
            setPushState('error');
            return false;
        } finally { setPushBusy(false); }
    }, [deviceId, primaryDeviceId]);

    const disablePush = useCallback(async () => {
        if (!pushSupported()) return;
        setPushBusy(true);
        try {
            const registration = await navigator.serviceWorker.ready;
            const subscription = await registration.pushManager.getSubscription();
            const endpoint = subscription?.endpoint;
            if (subscription) await subscription.unsubscribe();
            if (endpoint && supabaseCloud) {
                const { error: removeError } = await supabaseCloud.from(PUSH_TABLE).delete()
                    .eq('device_id', deviceId).eq('endpoint', endpoint);
                if (isRlsError(removeError)) {
                    throw new Error('Este dispositivo ya no pertenece a un vínculo activo.');
                }
                if (removeError) throw removeError;
            }
            setPushState('disabled');
        } catch (pushError) {
            setError(pushError.message || 'No se pudieron desactivar las notificaciones.');
            setPushState('error');
        } finally { setPushBusy(false); }
    }, [deviceId]);

    const syncPushState = useCallback(async () => {
        if (!pushSupported()) { setPushState('unsupported'); return; }
        if (!PUSH_PUBLIC_KEY) { setPushState('unconfigured'); return; }
        if (!supabaseCloud || !primaryDeviceId || !deviceId) return;
        try {
            if (typeof Notification !== 'undefined' && Notification.permission === 'denied') {
                setPushState('denied');
                return;
            }
            let registration = await Promise.race([
                navigator.serviceWorker.ready,
                new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 2500))
            ]).catch(() => null);

            if (!registration) {
                registration = await navigator.serviceWorker.getRegistration().catch(() => null);
            }

            let subscription = null;
            if (registration?.pushManager) {
                try {
                    subscription = await registration.pushManager.getSubscription();
                } catch { /* pushManager fallback */ }
            }

            if (!subscription || Notification.permission !== 'granted') {
                try {
                    await supabaseCloud.from(PUSH_TABLE).delete().eq('device_id', deviceId);
                } catch {}
                setPushState(Notification.permission === 'denied' ? 'denied' : 'disabled');
                return;
            }
            const row = buildPushRow({
                primaryDeviceId,
                deviceId,
                subscriptionJson: subscription.toJSON(),
            });
            const pushRegistration = await registerPushSubscription({ client: supabaseCloud, row });
            setPushState(pushRegistration.ok ? 'active' : 'disabled');
        } catch { setPushState('disabled'); }
    }, [deviceId, primaryDeviceId]);

    useEffect(() => { syncPushState(); }, [syncPushState]);
    useEffect(() => () => clearTimeout(readWriteTimerRef.current), []);

    return {
        messages, failedMessages, loading, sending, error, unreadCount, pushState, pushBusy,
        refresh, reload, clearConversation, deleteMessages, editMessage, markRead, markMessageRead, markMessagesReadThrough, sendMessage, retryMessage, enablePush, disablePush,
    };
}
