import {
  FastForward,
  Flag,
  MessageSquare,
  PhoneForwarded,
  Play,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Siren,
} from "lucide-react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

interface DemoControlsProps {
  onBlockNow: () => void;
  onConnectOrTakeMessage: () => void;
  onInjectScammerTurn1: () => void;
  onInjectScammerTurn2: () => void;
  onPassWithFlag: () => void;
  onReplay: () => void;
  onReplayFamilyBSignature: () => void;
  onReset: () => void;
  onStartAmbiguousScenario: () => void;
  onStartLegitimateScenario: () => void;
  onStartScamScenario: () => void;
  onTamperLedger: () => void;
}

export function DemoControls({
  onBlockNow,
  onConnectOrTakeMessage,
  onInjectScammerTurn1,
  onInjectScammerTurn2,
  onPassWithFlag,
  onReplay,
  onReplayFamilyBSignature,
  onReset,
  onStartAmbiguousScenario,
  onStartLegitimateScenario,
  onStartScamScenario,
  onTamperLedger,
}: DemoControlsProps) {
  return (
    <Card className="dashboard-card dashboard-card--full demo-controls" data-testid="demo-controls">
      <CardHeader className="card-heading">
        <span>Demo controls</span>
        <CardTitle>Recording controls</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="demo-controls__grid">
        <Button className="secondary-button" onClick={onStartScamScenario} type="button">
          <Play aria-hidden="true" size={18} />
          Start scam scenario
        </Button>
        <Button className="secondary-button" onClick={onInjectScammerTurn1} type="button">
          <MessageSquare aria-hidden="true" size={18} />
          Inject scammer turn 1
        </Button>
        <Button className="secondary-button" onClick={onInjectScammerTurn2} type="button">
          <MessageSquare aria-hidden="true" size={18} />
          Inject scammer turn 2
        </Button>
        <Button className="secondary-button" onClick={onBlockNow} type="button">
          <Siren aria-hidden="true" size={18} />
          Block now
        </Button>
        <Button className="secondary-button" onClick={onStartLegitimateScenario} type="button">
          <Play aria-hidden="true" size={18} />
          Start legitimate scenario
        </Button>
        <Button className="secondary-button" onClick={onConnectOrTakeMessage} type="button">
          <PhoneForwarded aria-hidden="true" size={18} />
          Connect/take message
        </Button>
        <Button className="secondary-button" onClick={onStartAmbiguousScenario} type="button">
          <Play aria-hidden="true" size={18} />
          Start ambiguous scenario
        </Button>
        <Button className="secondary-button" onClick={onPassWithFlag} type="button">
          <Flag aria-hidden="true" size={18} />
          Pass with flag
        </Button>
        <Button className="secondary-button" onClick={onReplayFamilyBSignature} type="button">
          <FastForward aria-hidden="true" size={18} />
          Replay Family B signature match
        </Button>
        <Button className="secondary-button" onClick={onReplay} type="button">
          <ShieldCheck aria-hidden="true" size={18} />
          Run selected scenario
        </Button>
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button className="secondary-button secondary-button--danger" type="button">
              <ShieldAlert aria-hidden="true" size={18} />
              Tamper ledger
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Invalidate the ledger proof?</AlertDialogTitle>
              <AlertDialogDescription>
                This demo action marks the current audit entry as tampered so the dashboard can show a broken proof chain.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction onClick={onTamperLedger}>Tamper ledger</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
        <Button className="secondary-button" onClick={onReset} type="button">
          <RotateCcw aria-hidden="true" size={18} />
          Reset
        </Button>
        </div>
      </CardContent>
    </Card>
  );
}
