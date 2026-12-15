import { useEffect, useState } from 'react';
import { getSafeProductImageUrl, markProductImageFailed } from '../../utils/productImageUrl';

export default function ProductImage({
    src,
    alt = '',
    className = 'w-full h-full object-contain',
    fallback = null,
}) {
    const safeInitial = getSafeProductImageUrl(src);
    const [activeSrc, setActiveSrc] = useState(safeInitial);

    useEffect(() => {
        setActiveSrc(getSafeProductImageUrl(src));
    }, [src]);

    if (!activeSrc) {
        return fallback;
    }

    return (
        <img
            src={activeSrc}
            alt={alt}
            className={className}
            loading="lazy"
            decoding="async"
            onError={() => {
                markProductImageFailed(activeSrc);
                setActiveSrc(null);
            }}
        />
    );
}
