import React from 'react';
import {
  SearchCommandsView,
  type SearchCommandEvent,
} from '../../../modules/soul-app-search-commands/src';
import { applySearchKeyboardCommand } from '../../store/searchKeyboardCommands';

export function SearchKeyboardCommandsHost({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <SearchCommandsView
      onCommand={(event: SearchCommandEvent) =>
        applySearchKeyboardCommand(event)
      }
    >
      {children}
    </SearchCommandsView>
  );
}
