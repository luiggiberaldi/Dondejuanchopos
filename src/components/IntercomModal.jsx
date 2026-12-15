import { useEffect, useRef, useState } from 'react';
import { continuesGroup, senderColor, senderInitials } from '../utils/intercomIdentity';
import { Bell, BellOff, Check, CheckSquare, LoaderCircle, MessageCircle, Pencil, RefreshCw, Send, Trash2, X } from 'lucide-react';
import { canEditMessage, countCodePoints, INTERCOM_MESSAGE_LIMIT, validateMessage } from '../utils/intercomModel';

function formatMessageDateTime(value) {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const yesterdayStart = new Date(todayStart - 86_400_000);
    const timeStr = new Intl.DateTimeFormat('es-VE', {
        hour: '2-digit', minute: '2-digit',
    }).format(date);
    if (date >= todayStart) return `Hoy, ${timeStr}`;
    if (date >= yesterdayStart) return `Ayer, ${timeStr}`;
    const dateStr = new Intl.DateTimeFormat('es-VE', {
        day: '2-digit', month: 'short',
    }).format(date);
    return `${dateStr}, ${timeStr}`;
}

export function IntercomTrigger({ unreadCount, onClick, label = 'Abrir intercomunicador', hideOnDesktop = false }) {
    return (
        <button type="button" onClick={onClick} aria-label={label}
            className={`fixed bottom-[calc(max(6.2rem,env(safe-area-inset-bottom)+5.7rem)+var(--dj-fab-offset,0px))] right-4 ${hideOnDesktop ? 'lg:hidden' : 'lg:bottom-6 lg:right-6'} z-30 flex h-14 w-14 items-center justify-center rounded-full bg-indigo-600 text-white shadow-xl ring-4 ring-white/70 transition-all hover:bg-indigo-700 active:scale-95 dark:ring-slate-900/70`}>
            <MessageCircle size={24} />
            {unreadCount > 0 && <span className="absolute -right-1 -top-1 min-w-6 rounded-full bg-rose-500 px-1.5 py-0.5 text-center text-xs font-black text-white">{unreadCount > 99 ? '99+' : unreadCount}</span>}
        </button>
    );
}

export function IntercomNavButton({ unreadCount, onClick, label = 'Abrir intercomunicador' }) {
    return (
        <button
            type="button"
            onClick={onClick}
            aria-label={label}
            title={label}
            className="hidden lg:flex relative shrink-0 items-center justify-center gap-2 rounded-xl bg-indigo-600 px-3.5 py-2 text-white font-bold text-xs shadow-md shadow-indigo-950/30 transition-all hover:bg-indigo-500 active:scale-95"
        >
            <MessageCircle size={18} strokeWidth={2.5} />
            <span className="tracking-wide whitespace-nowrap">Chat</span>
            {unreadCount > 0 && (
                <span className="min-w-5 rounded-full bg-rose-500 px-1.5 py-0.5 text-center text-[10px] font-black leading-none text-white">
                    {unreadCount > 99 ? '99+' : unreadCount}
                </span>
            )}
        </button>
    );
}

export default function IntercomModal({
    open,
    onClose,
    chat,
    currentDeviceId,
    pairingAvailable,
    dark = false,
}) {
    const [draft, setDraft] = useState('');
    // Edición de un mensaje propio (como WhatsApp): el campo de escritura pasa a
    // modo "editar" con el texto original; Enter guarda y Esc cancela.
    const [editingMessage, setEditingMessage] = useState(null);
    const [savingEdit, setSavingEdit] = useState(false);
    const textareaRef = useRef(null);
    // Reloj para ocultar el lápiz cuando vence la ventana de 15 minutos.
    const [now, setNow] = useState(() => Date.now());
    const [sendError, setSendError] = useState('');
    const [confirmingClear, setConfirmingClear] = useState(false);
    const [clearing, setClearing] = useState(false);
    const [selectionMode, setSelectionMode] = useState(false);
    const [selectedIds, setSelectedIds] = useState(new Set());
    const [confirmingDelete, setConfirmingDelete] = useState(false);
    const [deleting, setDeleting] = useState(false);
    const listRef = useRef(null);
    const bottomRef = useRef(null);
    const lastMessageRef = useRef(null);
    const [lastMessageVisible, setLastMessageVisible] = useState(false);
    const validation = validateMessage(draft);
    const count = countCodePoints(draft);

    const {
        markMessageRead,
        markMessagesReadThrough,
        messages,
        pushState,
        pushBusy,
        error,
        loading,
        refresh,
        reload,
        clearConversation,
        deleteMessages,
        editMessage,
        enablePush,
        disablePush,
        sending,
        sendMessage,
        retryMessage,
    } = chat;

    const exitSelectionMode = () => {
        setSelectionMode(false);
        setSelectedIds(new Set());
        setConfirmingDelete(false);
    };

    const startEditing = message => {
        setSendError('');
        setEditingMessage({ id: message.id, original: message.message });
        setDraft(message.message);
        setTimeout(() => {
            const field = textareaRef.current;
            if (!field) return;
            field.focus();
            field.setSelectionRange(field.value.length, field.value.length);
        }, 0);
    };

    const cancelEditing = () => {
        setEditingMessage(null);
        setDraft('');
        setSendError('');
    };

    const handleClose = () => {
        exitSelectionMode();
        cancelEditing();
        onClose();
    };

    useEffect(() => {
        if (!open) return undefined;
        const timer = setInterval(() => setNow(Date.now()), 30000);
        return () => clearInterval(timer);
    }, [open]);

    const toggleSelection = (id) => {
        setSelectedIds(prev => {
            const next = new Set(prev);
            if (next.has(id)) {
                next.delete(id);
            } else {
                next.add(id);
            }
            return next;
        });
    };

    const toggleSelectAll = () => {
        setSelectedIds(prev => {
            if (prev.size === messages.length) {
                return new Set();
            }
            return new Set(messages.map(m => m.id));
        });
    };

    const deleteSelected = async () => {
        if (!selectedIds.size || deleting) return;
        setDeleting(true);
        setSendError('');
        try {
            if (deleteMessages) {
                await deleteMessages([...selectedIds]);
            }
            exitSelectionMode();
        } catch (err) {
            setSendError(err.message || 'No se pudieron eliminar los mensajes.');
        } finally {
            setDeleting(false);
        }
    };

    useEffect(() => {
        if (!open) return undefined;
        const timer = setTimeout(() => {
            const list = listRef.current;
            if (list) list.scrollTop = list.scrollHeight;
            bottomRef.current?.scrollIntoView?.({ block: 'end' });
        }, 30);
        return () => clearTimeout(timer);
    }, [open, messages.length]);

    useEffect(() => {
        if (!open || !messages.length || !lastMessageRef.current || !('IntersectionObserver' in window)) {
            setLastMessageVisible(false);
            return undefined;
        }
        const observer = new IntersectionObserver(([entry]) => {
            setLastMessageVisible(entry.isIntersecting && entry.intersectionRatio >= 0.8);
        }, { threshold: 0.8 });
        observer.observe(lastMessageRef.current);
        return () => observer.disconnect();
    }, [open, messages.length]);

    useEffect(() => {
        if (!open || !lastMessageVisible) return;
        const latest = messages[messages.length - 1];
        if (latest) markMessagesReadThrough(latest.id);
    }, [lastMessageVisible, markMessagesReadThrough, messages, open]);

    useEffect(() => {
        if (!open) {
            exitSelectionMode();
            setLastMessageVisible(false);
        }
    }, [open]);

    useEffect(() => {
        if (!open || lastMessageVisible) return;
        const onScroll = () => {
            const node = listRef.current;
            if (!node) return;
            const threshold = 48;
            const atBottom = node.scrollHeight - node.scrollTop - node.clientHeight <= threshold;
            if (atBottom) {
                const latest = messages[messages.length - 1];
                if (latest) markMessagesReadThrough(latest.id);
            }
        };
        const node = listRef.current;
        node?.addEventListener('scroll', onScroll, { passive: true });
        return () => node?.removeEventListener('scroll', onScroll);
    }, [lastMessageVisible, markMessagesReadThrough, messages, open]);

    const retrySync = async () => {
        setSendError('');
        try {
            // Sincronización manual: recarga completa (con fallback para mocks sin reload).
            await (reload || refresh)();
        } catch (refreshError) {
            setSendError(refreshError.message || 'No se pudo recuperar la conversación.');
        }
    };

    const clearMessages = async () => {
        setSendError('');
        setClearing(true);
        try {
            await clearConversation();
            setConfirmingClear(false);
        } catch (clearError) {
            setSendError(clearError.message || 'No se pudo borrar la conversación.');
        } finally {
            setClearing(false);
        }
    };

    const submit = async (event) => {
        event?.preventDefault();
        if (editingMessage) {
            if (!validation.valid || savingEdit) return;
            setSendError('');
            setSavingEdit(true);
            try {
                await editMessage(editingMessage.id, validation.message);
                cancelEditing();
            } catch (editError) {
                setSendError(editError.message || 'No se pudo editar el mensaje.');
            } finally {
                setSavingEdit(false);
            }
            return;
        }
        if (!validation.valid || sending) return;
        setSendError('');
        try {
            const sentMessage = await sendMessage(validation.message);
            setDraft('');
            markMessageRead(sentMessage.id);
            bottomRef.current?.scrollIntoView({ block: 'end', behavior: 'smooth' });
        } catch (error) {
            setSendError(error.message || 'No se pudo enviar. Puedes reintentar.');
        }
    };

    if (!open) return null;
    const shell = dark ? 'bg-slate-950 text-slate-100' : 'bg-white text-slate-900';
    const muted = dark ? 'text-slate-400' : 'text-slate-500';
    const border = dark ? 'border-slate-800' : 'border-slate-200';

    return (
        <div className="fixed inset-0 z-[260] flex items-end justify-center bg-slate-950/60 p-0 backdrop-blur-sm sm:items-center sm:p-4" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) handleClose(); }}>
            <section role="dialog" aria-modal="true" aria-labelledby="intercom-title" className={`flex h-[min(760px,94dvh)] w-full max-w-lg flex-col overflow-hidden rounded-t-3xl shadow-2xl sm:rounded-3xl ${shell}`}>
                <header className={`flex items-center justify-between border-b px-4 py-3 ${border}`}>
                    <div>
                        <h2 id="intercom-title" className="text-lg font-black">Intercomunicador</h2>
                        <p className={`text-xs ${muted}`}>{pairingAvailable ? 'Caja · Supervisores' : 'Chat de texto'}</p>
                    </div>
                    <div className="flex items-center gap-0.5">
                        <button
                            type="button"
                            onClick={() => {
                                cancelEditing();
                                setSendError('');
                                setConfirmingClear(false);
                                setSelectionMode(v => !v);
                                setSelectedIds(new Set());
                                setConfirmingDelete(false);
                            }}
                            disabled={!pairingAvailable || messages.length === 0}
                            className={`flex h-11 w-11 items-center justify-center rounded-full hover:bg-slate-500/10 disabled:opacity-40 transition ${
                                selectionMode ? 'bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 font-bold' : muted
                            }`}
                            aria-label={selectionMode ? 'Salir del modo selección' : 'Seleccionar mensajes'}
                            title={selectionMode ? 'Salir del modo selección' : 'Seleccionar mensajes'}
                        >
                            <CheckSquare size={18} />
                        </button>
                        <button type="button" onClick={retrySync} className={`flex h-11 w-11 items-center justify-center rounded-full hover:bg-slate-500/10 ${muted}`} aria-label="Actualizar mensajes" title="Actualizar mensajes"><RefreshCw size={18} /></button>
                        <span className={`mx-1 h-5 w-px ${dark ? 'bg-slate-800' : 'bg-slate-200'}`} aria-hidden="true" />
                        <button
                            type="button"
                            onClick={() => { setSendError(''); setConfirmingClear(true); }}
                            disabled={!pairingAvailable || clearing || messages.length === 0 || selectionMode}
                            className={`flex h-11 w-11 items-center justify-center rounded-full hover:bg-rose-500/10 hover:text-rose-600 disabled:opacity-40 transition ${muted}`}
                            aria-label="Borrar todos los mensajes"
                            title="Borrar todos los mensajes"
                        >
                            <Trash2 size={18} />
                        </button>
                        <button type="button" onClick={handleClose} className={`flex h-11 w-11 items-center justify-center rounded-full hover:bg-slate-500/10 ${muted}`} aria-label="Cerrar chat" title="Cerrar chat"><X size={20} /></button>
                    </div>
                </header>

                {selectionMode ? (
                    <div className={`flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5 text-xs ${border} bg-indigo-50/70 dark:bg-indigo-950/40`}>
                        <span className={`font-bold ${dark ? 'text-indigo-200' : 'text-indigo-900'}`}>
                            {selectedIds.size === 0
                                ? 'Toca un mensaje para seleccionarlo'
                                : `${selectedIds.size} seleccionado${selectedIds.size !== 1 ? 's' : ''}`}
                        </span>
                        <span className="flex items-center gap-2">
                            <button
                                type="button"
                                onClick={toggleSelectAll}
                                className={`font-bold hover:underline ${dark ? 'text-indigo-300' : 'text-indigo-700'}`}
                            >
                                {selectedIds.size === messages.length ? 'Deseleccionar todos' : 'Seleccionar todos'}
                            </button>
                            <button
                                type="button"
                                onClick={exitSelectionMode}
                                className={`font-bold hover:underline ${muted}`}
                            >
                                Cancelar
                            </button>
                            <button
                                type="button"
                                onClick={() => setConfirmingDelete(true)}
                                disabled={selectedIds.size === 0 || deleting}
                                className="flex items-center gap-1 rounded-lg bg-rose-600 px-2.5 py-1.5 font-bold text-white shadow-sm hover:bg-rose-700 active:scale-95 disabled:opacity-40"
                            >
                                {deleting ? <LoaderCircle className="animate-spin" size={13} /> : <Trash2 size={13} />}
                                Eliminar ({selectedIds.size})
                            </button>
                        </span>
                    </div>
                ) : (
                    <div className={`flex items-center justify-between border-b px-4 py-2 ${border}`}>
                        <div className={`text-xs ${muted}`} aria-live="polite">{pushState === 'active' ? 'Avisos con pantalla apagada activos' : pushState === 'unsupported' ? 'Avisos con pantalla apagada no disponibles aquí' : pushState === 'unconfigured' ? 'Avisos con pantalla apagada pendientes de activar' : pushState === 'denied' ? 'Permiso de avisos bloqueado en este teléfono' : 'Avisos con pantalla apagada desactivados'}</div>
                        {pushState === 'active' ? (
                            <button type="button" onClick={disablePush} disabled={pushBusy} className={`flex items-center gap-1 text-xs font-bold ${muted}`}><BellOff size={14} /> Desactivar</button>
                        ) : pushState === 'disabled' || pushState === 'denied' || pushState === 'error' ? (
                            <button type="button" onClick={enablePush} disabled={pushBusy} className="flex items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1.5 text-xs font-bold text-white disabled:opacity-50">{pushBusy ? <LoaderCircle className="animate-spin" size={14} /> : <Bell size={14} />} Activar</button>
                        ) : null}
                    </div>
                )}

                {confirmingClear && (
                    <div role="alertdialog" aria-labelledby="intercom-clear-title" className={`flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3 text-xs ${border} bg-rose-50 text-rose-800 dark:bg-rose-950/40 dark:text-rose-200`}>
                        <span id="intercom-clear-title" className="font-bold">¿Borrar todos los mensajes de esta conversación? No se puede deshacer.</span>
                        <span className="flex gap-2">
                            <button type="button" onClick={() => setConfirmingClear(false)} disabled={clearing} className="rounded-lg px-2.5 py-1.5 font-bold hover:bg-slate-500/10 disabled:opacity-50">Cancelar</button>
                            <button type="button" onClick={clearMessages} disabled={clearing} className="flex items-center gap-1 rounded-lg bg-rose-600 px-2.5 py-1.5 font-bold text-white disabled:opacity-50">{clearing && <LoaderCircle className="animate-spin" size={14} />} Borrar todo</button>
                        </span>
                    </div>
                )}

                {confirmingDelete && (
                    <div role="alertdialog" aria-labelledby="intercom-delete-title" className={`flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3 text-xs ${border} bg-rose-50 text-rose-800 dark:bg-rose-950/40 dark:text-rose-200`}>
                        <span id="intercom-delete-title" className="font-bold">¿Eliminar {selectedIds.size} mensaje{selectedIds.size !== 1 ? 's' : ''} seleccionado{selectedIds.size !== 1 ? 's' : ''}? No se puede deshacer.</span>
                        <span className="flex gap-2">
                            <button type="button" onClick={() => setConfirmingDelete(false)} disabled={deleting} className="rounded-lg px-2.5 py-1.5 font-bold hover:bg-slate-500/10 disabled:opacity-50">Cancelar</button>
                            <button type="button" onClick={deleteSelected} disabled={deleting} className="flex items-center gap-1 rounded-lg bg-rose-600 px-2.5 py-1.5 font-bold text-white disabled:opacity-50">{deleting && <LoaderCircle className="animate-spin" size={14} />} Eliminar</button>
                        </span>
                    </div>
                )}

                {!pairingAvailable && <div className="bg-amber-50 px-4 py-3 text-xs text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">Falta vincular este dispositivo a una caja para intercambiar mensajes.</div>}
                {(error || sendError) && (
                    <div role="alert" className="flex items-center justify-between gap-2 border-b border-rose-200/70 bg-rose-50 px-4 py-2 text-xs font-medium text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200">
                        <span>{sendError || error}</span>
                        <button type="button" onClick={sendError ? () => setSendError('') : retrySync} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full hover:bg-rose-500/10" aria-label={sendError ? 'Cerrar aviso' : 'Reintentar actualización'}>
                            {sendError ? <X size={15} /> : <RefreshCw size={15} />}
                        </button>
                    </div>
                )}

                <div className="relative min-h-0 flex-1 flex flex-col overflow-hidden">
                    {/* Logo de fondo cuando hay mensajes */}
                    {messages.length > 0 && (
                        <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-4 select-none z-0">
                            <img
                                src={dark ? './logodark.png' : './logo.png'}
                                alt=""
                                aria-hidden="true"
                                className="w-[90%] max-w-[440px] max-h-[85%] object-contain"
                            />
                        </div>
                    )}

                    <div ref={listRef} className="relative z-10 min-h-0 flex-1 overflow-y-auto px-4 py-4" aria-live="polite">
                        {loading ? (
                            <div className={`flex h-full items-center justify-center gap-2 text-sm ${muted}`}>
                                <LoaderCircle className="animate-spin" size={18} /> Cargando conversación…
                            </div>
                        ) : messages.length === 0 ? (
                            <div className={`flex h-full flex-col items-center justify-center p-4 text-center ${muted}`}>
                                <img
                                    src={dark ? './logodark.png' : './logo.png'}
                                    alt=""
                                    aria-hidden="true"
                                    className="w-[85%] max-w-[360px] max-h-[50%] object-contain select-none pointer-events-none mb-4"
                                />
                                <p className="font-bold text-sm">Todavía no hay mensajes</p>
                                <p className="mt-1 text-xs">Escribe para iniciar la conversación.</p>
                            </div>
                        ) : (
                            <div>
                                {messages.map((message, index) => {
                                    const own = message.sender_device_id === currentDeviceId;
                                    const isLatest = index === messages.length - 1;
                                    const isSelected = selectedIds.has(message.id);
                                    // Mensajes seguidos (≤ 5 min) de la misma persona: sin repetir nombre ni avatar.
                                    const grouped = continuesGroup(messages[index - 1], message);
                                    const senderName = message.sender_name || (message.sender_role === 'pos' ? 'Caja' : 'Supervisor');
                                    const identity = own ? null : senderColor(message.sender_device_id);
                                    return (
                                        <article
                                            key={message.id}
                                            ref={isLatest ? lastMessageRef : undefined}
                                            onClick={selectionMode ? () => toggleSelection(message.id) : undefined}
                                            className={`group flex items-center gap-2.5 ${own ? 'justify-end' : 'justify-start'} ${
                                                index === 0 ? '' : grouped ? 'mt-1' : 'mt-3'
                                            } ${
                                                selectionMode ? 'cursor-pointer select-none' : ''
                                            }`}
                                        >
                                            {selectionMode && !own && (
                                                <div
                                                    className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md border-2 transition-colors ${
                                                        isSelected
                                                            ? 'border-indigo-600 bg-indigo-600 text-white'
                                                            : dark ? 'border-slate-600 bg-slate-900/60' : 'border-slate-300 bg-white'
                                                    }`}
                                                >
                                                    {isSelected && <Check size={12} strokeWidth={3} />}
                                                </div>
                                            )}
                                            {!own && (
                                                grouped ? (
                                                    <div className="w-8 shrink-0" aria-hidden="true" />
                                                ) : (
                                                    <div
                                                        className="flex h-8 w-8 shrink-0 self-start items-center justify-center rounded-full text-[11px] font-black text-white shadow-sm select-none"
                                                        style={{ backgroundColor: identity.color }}
                                                        title={senderName}
                                                        aria-hidden="true"
                                                    >
                                                        {senderInitials(senderName)}
                                                    </div>
                                                )
                                            )}
                                            <div
                                                style={own ? undefined : { borderLeft: `3px solid ${identity.color}` }}
                                                className={`max-w-[80%] rounded-2xl px-3.5 py-2.5 transition-all ${
                                                    own
                                                        ? 'rounded-br-md bg-indigo-600 text-white'
                                                        : dark
                                                            ? 'rounded-bl-md bg-slate-800 text-slate-100'
                                                            : 'rounded-bl-md bg-slate-100 text-slate-900'
                                                } ${
                                                    (selectionMode && isSelected) || editingMessage?.id === message.id
                                                        ? 'ring-2 ring-indigo-500 ring-offset-2 ring-offset-white dark:ring-offset-slate-950'
                                                        : ''
                                                }`}
                                            >
                                                {!own && !grouped && (
                                                    <div className="mb-1 flex items-center gap-1.5 text-[11px] font-black">
                                                        <span style={{ color: identity.color }}>{senderName}</span>
                                                        {message.sender_role === 'pos' && (
                                                            <span className={`rounded px-1 py-px text-[9px] font-black uppercase tracking-wide ${
                                                                dark ? 'bg-slate-700 text-slate-200' : 'bg-slate-200 text-slate-600'
                                                            }`}>
                                                                Caja
                                                            </span>
                                                        )}
                                                    </div>
                                                )}
                                                <p className="whitespace-pre-wrap break-words text-sm">{message.message}</p>
                                                <div className={`mt-1 flex items-center justify-end gap-1.5 text-[10px] ${own ? 'text-indigo-100' : muted}`}>
                                                    {own && !selectionMode && editMessage && canEditMessage(message, currentDeviceId, now) && (
                                                        <button
                                                            type="button"
                                                            onClick={(e) => { e.stopPropagation(); startEditing(message); }}
                                                            className="mr-auto flex items-center gap-1 rounded px-1 py-0.5 font-bold opacity-80 hover:bg-white/15 hover:opacity-100"
                                                            aria-label="Editar mensaje"
                                                            title="Editar (hasta 15 min después de enviarlo)"
                                                        >
                                                            <Pencil size={11} /> Editar
                                                        </button>
                                                    )}
                                                    {message.edited_at && <span className="italic">Editado</span>}
                                                    <span>{formatMessageDateTime(message.created_at)}</span>
                                                    {own && (message.delivery_state === 'sending' ? (
                                                        <LoaderCircle className="animate-spin" size={12} />
                                                    ) : message.delivery_state === 'failed' ? (
                                                        <button
                                                            type="button"
                                                            onClick={(e) => {
                                                                e.stopPropagation();
                                                                retryMessage(message.id).catch(retryError => setSendError(retryError.message || 'No se pudo reintentar.'));
                                                            }}
                                                            className="font-bold underline"
                                                        >
                                                            Reintentar
                                                        </button>
                                                    ) : (
                                                        <Check size={12} />
                                                    ))}
                                                </div>
                                            </div>
                                            {selectionMode && own && (
                                                <div
                                                    className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md border-2 transition-colors ${
                                                        isSelected
                                                            ? 'border-indigo-600 bg-indigo-600 text-white'
                                                            : dark ? 'border-slate-600 bg-slate-900/60' : 'border-slate-300 bg-white'
                                                    }`}
                                                >
                                                    {isSelected && <Check size={12} strokeWidth={3} />}
                                                </div>
                                            )}
                                        </article>
                                    );
                                })}
                                <div ref={bottomRef} />
                            </div>
                        )}
                    </div>
                </div>

                <div className={`border-t px-3 pb-[max(env(safe-area-inset-bottom),0.75rem)] pt-3 ${border}`}>
                    {editingMessage && (
                        <div className="mb-2 flex items-center gap-2 rounded-xl border-l-4 border-indigo-500 bg-indigo-500/10 px-3 py-1.5">
                            <Pencil size={14} className="shrink-0 text-indigo-500" />
                            <div className="min-w-0 flex-1">
                                <p className="text-[11px] font-black text-indigo-600 dark:text-indigo-400">Editando mensaje</p>
                                <p className={`truncate text-xs ${muted}`}>{editingMessage.original}</p>
                            </div>
                            <button
                                type="button"
                                onClick={cancelEditing}
                                className={`rounded-full p-1 hover:bg-slate-500/10 ${muted}`}
                                aria-label="Cancelar edición"
                                title="Cancelar edición"
                            >
                                <X size={16} />
                            </button>
                        </div>
                    )}
                    <form onSubmit={submit} className="flex items-end gap-2">
                        <div className="min-w-0 flex-1">
                            <label className="sr-only" htmlFor="intercom-message">Mensaje</label>
                            <textarea
                                id="intercom-message"
                                ref={textareaRef}
                                value={draft}
                                onChange={event => setDraft(event.target.value)}
                                onKeyDown={event => {
                                    if (event.key === 'Escape' && editingMessage) { event.preventDefault(); cancelEditing(); return; }
                                    if (event.key === 'Enter' && !event.shiftKey) submit(event);
                                }}
                                rows={2}
                                maxLength={640}
                                placeholder={selectionMode ? 'Modo selección activo…' : 'Escribe un mensaje…'}
                                disabled={!pairingAvailable || loading || selectionMode}
                                className={`max-h-28 min-h-12 w-full resize-none rounded-2xl border px-3 py-2.5 text-sm outline-none focus:border-indigo-500 disabled:opacity-50 ${dark ? 'border-slate-700 bg-slate-900 placeholder:text-slate-500' : 'border-slate-200 bg-slate-50 placeholder:text-slate-400'}`}
                            />
                            <div className={`mt-0.5 text-right text-[10px] ${count > INTERCOM_MESSAGE_LIMIT ? 'text-rose-500' : muted}`}>
                                {count}/{INTERCOM_MESSAGE_LIMIT}
                            </div>
                        </div>
                        <button
                            type="submit"
                            disabled={!pairingAvailable || !validation.valid || sending || savingEdit || selectionMode}
                            className="mb-5 flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-indigo-600 text-white shadow-lg disabled:cursor-not-allowed disabled:opacity-40"
                            aria-label={editingMessage ? 'Guardar edición' : 'Enviar mensaje'}
                        >
                            {sending || savingEdit
                                ? <LoaderCircle className="animate-spin" size={18} />
                                : editingMessage ? <Check size={18} /> : <Send size={18} />}
                        </button>
                    </form>
                    {draft && !validation.valid && <p role="alert" className="px-1 text-xs text-rose-500">{validation.reason}</p>}
                    <p className={`mt-1 text-center text-[10px] ${muted}`}>Solo texto · no usar para autorizar operaciones</p>
                </div>
            </section>
        </div>
    );
}
