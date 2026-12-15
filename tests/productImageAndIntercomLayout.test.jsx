import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, fireEvent } from '@testing-library/react';
import {
    getSafeProductImageUrl,
    markProductImageFailed,
    resetFailedProductImagesForTests,
} from '../src/utils/productImageUrl';
import ProductImage from '../src/components/common/ProductImage';
import IntercomModal, { IntercomNavButton, IntercomTrigger } from '../src/components/IntercomModal';

describe('v1.2.5 — ProductImage y layout responsive de IntercomTrigger', () => {
    beforeEach(() => {
        resetFailedProductImagesForTests();
    });

    it('bloquea el host muerto oshexsmweswzbwaksvra.supabase.co y preserva URLs válidas / data / blob', () => {
        expect(getSafeProductImageUrl('https://oshexsmweswzbwaksvra.supabase.co/storage/v1/object/public/products/a.jpg')).toBeNull();
        expect(getSafeProductImageUrl('http://OSHEXSMWESWZBWAKSVRA.supabase.co/x.png')).toBeNull();
        expect(getSafeProductImageUrl('https://kcananrtcmckovdstvao.supabase.co/storage/v1/object/public/products/ok.png'))
            .toBe('https://kcananrtcmckovdstvao.supabase.co/storage/v1/object/public/products/ok.png');
        expect(getSafeProductImageUrl('data:image/png;base64,AAAA')).toBe('data:image/png;base64,AAAA');
        expect(getSafeProductImageUrl('blob:http://localhost/1234')).toBe('blob:http://localhost/1234');
        expect(getSafeProductImageUrl('https://[bad-url')).toBeNull();
    });

    it('ProductImage renderiza fallback sin <img> para host muerto y cachea URLs que disparan onError', () => {
        const { container: cDead, getByTestId: gDead } = render(
            <ProductImage
                src="https://oshexsmweswzbwaksvra.supabase.co/storage/v1/object/public/p/1.jpg"
                alt="Muerto"
                fallback={<span data-testid="fb">ICON</span>}
            />,
        );
        expect(cDead.querySelector('img')).toBeNull();
        expect(gDead('fb')).toBeTruthy();

        const liveUrl = 'https://kcananrtcmckovdstvao.supabase.co/storage/v1/object/public/p/2.jpg';
        const { container, getByTestId } = render(
            <ProductImage src={liveUrl} alt="Vivo" fallback={<span data-testid="fb2">ICON2</span>} />,
        );
        const img = container.querySelector('img');
        expect(img).toBeTruthy();
        expect(img.getAttribute('loading')).toBe('lazy');
        expect(img.getAttribute('decoding')).toBe('async');

        fireEvent.error(img);
        expect(container.querySelector('img')).toBeNull();
        expect(getByTestId('fb2')).toBeTruthy();
        expect(getSafeProductImageUrl(liveUrl)).toBeNull();
    });

    it('IntercomTrigger usa z-30 (nunca z-[70]) y clases Tailwind responsive sin inline style', () => {
        const { getByRole } = render(<IntercomTrigger unreadCount={2} onClick={vi.fn()} />);
        const btn = getByRole('button', { name: 'Abrir intercomunicador' });
        const cls = btn.className;

        expect(cls).toContain('z-30');
        expect(cls).not.toContain('z-[70]');
        expect(cls).toContain('--dj-fab-offset');
        expect(cls).toContain('safe-area-inset-bottom');
        expect(cls).toContain('lg:bottom-6');
        expect(btn.getAttribute('style')).toBeNull();
    });

    it('IntercomTrigger con hideOnDesktop oculta el FAB en escritorio y IntercomNavButton toma el relevo en la barra inferior', () => {
        const onFabClick = vi.fn();
        const onNavClick = vi.fn();
        const { getAllByRole } = render(
            <>
                <IntercomTrigger unreadCount={3} onClick={onFabClick} hideOnDesktop />
                <IntercomNavButton unreadCount={3} onClick={onNavClick} />
            </>,
        );

        const [fab, navBtn] = getAllByRole('button', { name: 'Abrir intercomunicador' });
        expect(fab.className).toContain('lg:hidden');
        expect(fab.className).not.toContain('lg:bottom-6');
        expect(navBtn.className).toContain('hidden');
        expect(navBtn.className).toContain('lg:flex');
        expect(navBtn.textContent).toContain('Chat');
        expect(navBtn.textContent).toContain('3');

        fireEvent.click(navBtn);
        expect(onNavClick).toHaveBeenCalledTimes(1);
    });

    it('IntercomModal se renderiza en z-[260] por encima de la barra flotante de inventario del Monitor (z-[250])', () => {
        const chat = {
            markRead: vi.fn(),
            markMessageRead: vi.fn(),
            markMessagesReadThrough: vi.fn(),
            messages: [],
            pushState: 'unconfigured',
            pushBusy: false,
            error: '',
            loading: false,
            refresh: vi.fn(),
            enablePush: vi.fn(),
            disablePush: vi.fn(),
            sending: false,
            sendMessage: vi.fn(),
            retryMessage: vi.fn(),
            clearConversation: vi.fn(),
        };
        const { getByRole } = render(
            <IntercomModal open onClose={vi.fn()} chat={chat} currentDeviceId="pos-1" pairingAvailable />,
        );
        const dialog = getByRole('dialog');
        expect(dialog.parentElement?.className).toContain('z-[260]');
    });
});
