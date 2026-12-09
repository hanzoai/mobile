import { Text, XStack } from '@hanzo/gui'

import type { ModelStabilityTier } from '@/lib/private-ai'

export function PrivateModelBadges(props: {
  stabilityTier?: ModelStabilityTier
  stabilityLabel?: 'Qualified' | 'Experimental'
  privateScopeLabel?: 'Private · Nio'
}) {
  const { stabilityTier, stabilityLabel, privateScopeLabel } = props
  if (!stabilityLabel && !privateScopeLabel) return null

  const qualified = stabilityTier === 'qualified'
  const experimental = stabilityTier === 'experimental'

  return (
    <XStack items="center" gap={4} flexWrap="wrap">
      {stabilityLabel ? (
        <XStack
          px={6}
          py={1.5}
          rounded={9999}
          bg={qualified ? 'rgba(255,255,255,0.14)' : 'transparent'}
          borderWidth={1}
          borderStyle={experimental ? 'dashed' : 'solid'}
          borderColor={qualified ? 'rgba(255,255,255,0.28)' : 'rgba(255,255,255,0.22)'}
        >
          <Text
            color={qualified ? '#ffffff' : 'rgba(255,255,255,0.72)'}
            fontSize={10}
            fontWeight={qualified ? '600' : '500'}
            letterSpacing={0.2}
            lineHeight={13}
          >
            {stabilityLabel}
          </Text>
        </XStack>
      ) : null}
      {privateScopeLabel ? (
        <XStack
          px={6}
          py={1.5}
          rounded={9999}
          bg="rgba(255,255,255,0.08)"
          borderWidth={1}
          borderColor="rgba(255,255,255,0.18)"
        >
          <Text
            color="rgba(255,255,255,0.82)"
            fontSize={10}
            fontWeight="500"
            letterSpacing={0.2}
            lineHeight={13}
          >
            {privateScopeLabel}
          </Text>
        </XStack>
      ) : null}
    </XStack>
  )
}
