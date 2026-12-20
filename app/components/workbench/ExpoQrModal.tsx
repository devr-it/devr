import { useStore as useAtom } from '@nanostores/react';
import type { FC } from 'react';
import { QRCode as QrImage } from 'react-qrcode-logo';
import {
  Dialog as Sheet,
  DialogDescription as SheetText,
  DialogRoot as SheetRoot,
  DialogTitle as SheetTitle,
} from '~/components/ui/Dialog';
import { expoUrlAtom as expoLink } from '~/lib/stores/preview/qrCodeStore';

interface ExpoQrModalProps {
  open: boolean;
  onClose(): void;
}

/** Brand-purple frame around the code, with the app mark in the middle. */
const CODE_LOOK = { borderRadius: 16, padding: 2, backgroundColor: '#8a5fff' };
const LOGO_SIZE = 50;

/** A code to scan with Expo Go, so a mobile project opens on a real phone. */
export const ExpoQrModal: FC<ExpoQrModalProps> = ({ open, onClose }) => {
  const link = useAtom(expoLink);

  const code = link ? (
    <QrImage
      value={link}
      size={200}
      style={CODE_LOOK}
      logoImage="/favicon.svg"
      logoWidth={LOGO_SIZE}
      logoHeight={LOGO_SIZE}
      logoPadding={3}
      logoPaddingStyle="square"
      removeQrCodeBehindLogo
    />
  ) : (
    <div className="text-center text-gray-500">No Expo link found yet.</div>
  );

  return (
    <SheetRoot
      open={open}
      onOpenChange={(stillOpen) => {
        if (!stillOpen) {
          onClose();
        }
      }}
    >
      <Sheet showCloseButton onClose={onClose} className="!mx-auto !max-w-md !flex-col text-center !text-center">
        <div className="flex flex-col items-center justify-center gap-5 rounded-md border !border-devr-elements-borderColor bg-devr-elements-background-depth-2 p-6">
          <div className="i-devr:expo h-10 w-10 text-devr-elements-textPrimary" />
          <SheetTitle className="text-lg font-semibold leading-6 text-devr-elements-textTertiary">
            Open it on your phone
          </SheetTitle>
          <SheetText className="max-w-sm rounded-md border border-devr-elements-borderColor bg-devr-elements-background-depth-3 p-1">
            Point the Expo Go app at this code to run the project on your device.
          </SheetText>
          <div className="my-6 flex flex-col items-center">{code}</div>
        </div>
      </Sheet>
    </SheetRoot>
  );
};
