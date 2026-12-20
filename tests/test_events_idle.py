"""Idle exit: work this process is doing keeps it alive, not only Desktop sessions and hub runs."""
import unittest
from unittest import mock

from agent_hub import events


class Busy(unittest.TestCase):
    def test_a_chat_turn_in_flight_keeps_the_hub_alive(self):
        with mock.patch.object(events, '_runs_active', return_value=False), \
                mock.patch('agent_hub.legacy.session_list', return_value=[]), \
                mock.patch('agent_hub.chat.any_running', return_value=True):
            self.assertTrue(events._busy())

    def test_nothing_running_is_idle(self):
        with mock.patch.object(events, '_runs_active', return_value=False), \
                mock.patch('agent_hub.legacy.session_list', return_value=[{'state': 'idle'}]), \
                mock.patch('agent_hub.chat.any_running', return_value=False):
            self.assertFalse(events._busy())

    def test_a_running_session_or_run_is_busy(self):
        with mock.patch.object(events, '_runs_active', return_value=False), \
                mock.patch('agent_hub.legacy.session_list', return_value=[{'state': 'running'}]), \
                mock.patch('agent_hub.chat.any_running', return_value=False):
            self.assertTrue(events._busy())
        with mock.patch.object(events, '_runs_active', return_value=True):
            self.assertTrue(events._busy())


if __name__ == '__main__':
    unittest.main()
