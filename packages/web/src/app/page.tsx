import { SetupBanner } from '@/features/setup/SetupBanner';
import { BoardView } from '@/views/BoardView';

export default function Page() {
  return (
    <>
      <SetupBanner />
      <BoardView />
    </>
  );
}
