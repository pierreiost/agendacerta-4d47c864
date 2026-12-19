import { useState, useMemo, useEffect, useRef } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Calendar } from '@/components/ui/calendar';
import { Switch } from '@/components/ui/switch';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'; // Used for recurrence selects
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { Separator } from '@/components/ui/separator';
import { cn } from '@/lib/utils';
import { useCustomers, Customer } from '@/hooks/useCustomers';
import { useBookingRPC } from '@/hooks/useBookingRPC';
import { useVenue } from '@/contexts/VenueContext';
import { useFormPersist } from '@/hooks/useFormPersist';
import { useOperatingHours } from '@/hooks/useOperatingHours';
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { CustomerFormDialog } from '@/components/customers/CustomerFormDialog';
import type { Tables } from '@/integrations/supabase/types';
import { getSpaceColor } from './AgendaSidebar';
import {
  format,
  setHours,
  setMinutes,
  isBefore,
  startOfDay,
  endOfDay,
} from 'date-fns';
import { ptBR } from 'date-fns/locale';
import {
  User,
  CalendarIcon,
  Clock,
  MapPin,
  ChevronRight,
  ChevronLeft,
  Check,
  Plus,
  Search,
  DollarSign,
  Mail,
  Phone,
  Repeat,
} from 'lucide-react';

type Space = Tables<'spaces'> & {
  category?: Tables<'categories'> | null;
};

interface BookingWizardProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  spaces: Space[];
  allSpaces: Space[];
  defaultSlot?: { spaceId: string; date: Date; hour: number } | null;
}

// Duration options removed – now dynamically computed from operating hours

const RECURRENCE_OPTIONS = [
  { value: 'weekly', label: 'Semanal' },
  { value: 'monthly', label: 'Mensal' },
];

const RECURRENCE_COUNT_OPTIONS = [
  { value: '4', label: '4 vezes' },
  { value: '8', label: '8 vezes' },
  { value: '12', label: '12 vezes' },
  { value: '24', label: '24 vezes' },
  { value: '52', label: '52 vezes (1 ano semanal)' },
];

const schema = z.object({
  customerId: z.string().optional(),
  customerName: z.string().min(1, 'Nome é obrigatório'),
  customerEmail: z.string().email('Email inválido').optional().or(z.literal('')),
  customerPhone: z.string().optional(),
  spaceId: z.string().min(1, 'Espaço é obrigatório'),
  date: z.date({ required_error: 'Data é obrigatória' }),
  startHour: z.string().min(1, 'Horário inicial é obrigatório'),
  endHour: z.string().min(1, 'Horário final é obrigatório'),
  notes: z.string().optional(),
  isRecurring: z.boolean().optional(),
  recurrenceType: z.enum(['weekly', 'monthly']).optional(),
  recurrenceCount: z.string().optional(),
});

type FormData = z.infer<typeof schema>;

export function BookingWizard({
  open,
  onOpenChange,
  spaces,
  allSpaces,
  defaultSlot,
}: BookingWizardProps) {
  const [step, setStep] = useState(1);
  const [customerSearch, setCustomerSearch] = useState('');
  const [customerPopoverOpen, setCustomerPopoverOpen] = useState(false);
  const [newCustomerDialogOpen, setNewCustomerDialogOpen] = useState(false);
  const [datePickerOpen, setDatePickerOpen] = useState(false);
  const [confirmArmed, setConfirmArmed] = useState(false);
  const [customPriceStr, setCustomPriceStr] = useState('');
  const submitLockRef = useRef(false);

  const { currentVenue } = useVenue();
  const { customers } = useCustomers();
  const { createBookingAtomic, createRecurringBookings } = useBookingRPC();

  const form = useForm<FormData>({
    resolver: zodResolver(schema),
    defaultValues: {
      customerName: '',
      customerEmail: '',
      customerPhone: '',
      spaceId: '',
      startHour: '',
      endHour: '',
      notes: '',
    },
  });

  const { watch, setValue, reset, handleSubmit, formState: { errors } } = form;

  // Form persistence - only active when dialog is open
  const { clearDraft } = useFormPersist({
    form,
    key: `booking_wizard_${currentVenue?.id || 'default'}`,
    exclude: ['customerId'], // Don't persist customerId as it may be invalid
    debounceMs: 300,
    showRecoveryToast: open, // Only show toast when dialog opens
  });

  const selectedSpaceId = watch('spaceId');
  const selectedDate = watch('date');
  const startHour = watch('startHour');
  const endHour = watch('endHour');
  const customerName = watch('customerName');
  const isRecurring = watch('isRecurring');
  const recurrenceType = watch('recurrenceType');
  const recurrenceCount = watch('recurrenceCount');

  // Duration state for card-based time selection
  const [selectedDuration, setSelectedDuration] = useState<number | null>(null);

  // Fetch operating hours for the venue
  const { hours: operatingHours } = useOperatingHours(currentVenue?.id);

  // Fetch existing bookings for the selected space+date to show availability
  const { data: spaceBookings = [] } = useQuery({
    queryKey: ['space-day-bookings', selectedSpaceId, selectedDate?.toISOString()],
    queryFn: async () => {
      if (!selectedSpaceId || !selectedDate || !currentVenue?.id) return [];
      const dayStart = startOfDay(selectedDate);
      const dayEnd = endOfDay(selectedDate);
      const { data } = await supabase
        .from('bookings')
        .select('start_time, end_time')
        .eq('space_id', selectedSpaceId)
        .eq('venue_id', currentVenue.id)
        .neq('status', 'CANCELLED')
        .gte('start_time', dayStart.toISOString())
        .lte('start_time', dayEnd.toISOString());
      return data || [];
    },
    enabled: !!selectedSpaceId && !!selectedDate && !!currentVenue?.id,
  });

  // Generate available time slots based on operating hours
  const availableTimeSlots = useMemo(() => {
    if (!selectedDate) return [];
    // Block past dates entirely
    const today = startOfDay(new Date());
    if (isBefore(selectedDate, today)) return [];
    
    const dayOfWeek = selectedDate.getDay();
    const dayConfig = operatingHours.find(h => h.day_of_week === dayOfWeek);
    if (!dayConfig || !dayConfig.is_open) return [];
    const openHour = parseInt(dayConfig.open_time.split(':')[0]);
    const closeHour = parseInt(dayConfig.close_time.split(':')[0]);
    const slots: number[] = [];
    const now = new Date();
    const isToday = selectedDate.toDateString() === now.toDateString();
    for (let h = openHour; h < closeHour; h++) {
      if (isToday && h <= now.getHours()) continue;
      slots.push(h);
    }
    return slots;
  }, [selectedDate, operatingHours]);

  // Check which slots are occupied
  const occupiedSlots = useMemo(() => {
    const occupied = new Set<number>();
    spaceBookings.forEach(b => {
      const bStart = new Date(b.start_time);
      const bEnd = new Date(b.end_time);
      for (let h = bStart.getHours(); h < bEnd.getHours(); h++) {
        occupied.add(h);
      }
    });
    return occupied;
  }, [spaceBookings]);

  // Available durations based on selected start time
  const availableDurations = useMemo(() => {
    if (!startHour || !selectedDate) return [];
    const dayOfWeek = selectedDate.getDay();
    const dayConfig = operatingHours.find(h => h.day_of_week === dayOfWeek);
    if (!dayConfig) return [];
    const closeHour = parseInt(dayConfig.close_time.split(':')[0]);
    const start = parseInt(startHour);
    const maxDuration = closeHour - start;
    const durations: number[] = [];
    for (let d = 1; d <= Math.min(maxDuration, 4); d++) {
      let allFree = true;
      for (let h = start; h < start + d; h++) {
        if (occupiedSlots.has(h)) {
          allFree = false;
          break;
        }
      }
      if (allFree) {
        durations.push(d);
      } else {
        break;
      }
    }
    return durations;
  }, [startHour, selectedDate, operatingHours, occupiedSlots]);

  // Handle time slot selection
  const handleTimeSlotSelect = (hour: number) => {
    setValue('startHour', hour.toString());
    setSelectedDuration(null);
    setValue('endHour', '');
  };

  // Handle duration selection
  const handleDurationSelect = (duration: number) => {
    setSelectedDuration(duration);
    setValue('endHour', (parseInt(startHour) + duration).toString());
  };

  // Track if we should restore from draft or use defaultSlot
  const initialLoadRef = useRef(true);

  // Reset form when dialog opens with defaultSlot
  useEffect(() => {
    if (open) {
      setStep(1);
      setSelectedDuration(null);
      setConfirmArmed(false);
      setCustomPriceStr('');
      submitLockRef.current = false;
      // Only reset with defaultSlot values if this is a fresh open with a slot
      if (defaultSlot && initialLoadRef.current) {
        reset({
          customerName: '',
          customerEmail: '',
          customerPhone: '',
          spaceId: defaultSlot.spaceId,
          date: defaultSlot.date,
          startHour: defaultSlot.hour.toString(),
          endHour: '',
          notes: '',
        });
        clearDraft(); // Clear any existing draft when using defaultSlot
      }
      initialLoadRef.current = false;
    } else {
      initialLoadRef.current = true;
    }
  }, [open, defaultSlot, reset, clearDraft]);

  const filteredCustomers = useMemo(() => {
    if (!customerSearch) return customers.slice(0, 10);
    const search = customerSearch.toLowerCase();
    return customers.filter(
      (c) =>
        c.name.toLowerCase().includes(search) ||
        c.email?.toLowerCase().includes(search) ||
        c.phone?.includes(search)
    ).slice(0, 10);
  }, [customers, customerSearch]);

  const selectedSpace = useMemo(() => {
    return spaces.find((s) => s.id === selectedSpaceId);
  }, [spaces, selectedSpaceId]);

  const pricePreview = useMemo(() => {
    if (!selectedSpace || !startHour || !endHour) return null;
    const hours = parseInt(endHour) - parseInt(startHour);
    if (hours <= 0) return null;
    return hours * (selectedSpace.price_per_hour ?? 0);
  }, [selectedSpace, startHour, endHour]);

  const handleSelectCustomer = (customer: Customer) => {
    setValue('customerId', customer.id);
    setValue('customerName', customer.name);
    setValue('customerEmail', customer.email || '');
    setValue('customerPhone', customer.phone || '');
    setCustomerPopoverOpen(false);
    setCustomerSearch('');
  };

  const handleClearCustomer = () => {
    setValue('customerId', undefined);
    setValue('customerName', '');
    setValue('customerEmail', '');
    setValue('customerPhone', '');
  };

  const handleNewCustomerCreated = (customer: Customer) => {
    handleSelectCustomer(customer);
    setNewCustomerDialogOpen(false);
  };

  const canProceedToStep2 = customerName && customerName.trim().length > 0;
  const canProceedToStep3 =
    selectedSpaceId && selectedDate && startHour && endHour && parseInt(endHour) > parseInt(startHour);

  const handleFinalConfirm = () => {
    if (step !== 3 || !confirmArmed || submitLockRef.current) return;
    submitLockRef.current = true;
    handleSubmit(doSubmit)();
  };

  const doSubmit = async (data: FormData) => {
    if (!currentVenue?.id || !data.date) {
      submitLockRef.current = false;
      return;
    }

    const conflictStart = setMinutes(setHours(data.date, parseInt(data.startHour)), 0);
    const conflictEnd = setMinutes(setHours(data.date, parseInt(data.endHour)), 0);
    const { data: conflicts } = await supabase
      .from('bookings')
      .select('id')
      .eq('venue_id', currentVenue.id)
      .eq('space_id', data.spaceId)
      .neq('status', 'CANCELLED')
      .lt('start_time', conflictEnd.toISOString())
      .gt('end_time', conflictStart.toISOString())
      .limit(1);
    if (conflicts && conflicts.length > 0 && !data.isRecurring) {
      submitLockRef.current = false;
      alert('Este horário já está ocupado neste espaço. Escolha outro horário.');
      return;
    }

    const space = spaces.find((s) => s.id === data.spaceId);
    const isRecurringBooking = data.isRecurring && data.recurrenceCount && parseInt(data.recurrenceCount) > 1;
    
    if (isRecurringBooking) {
      const hours = parseInt(data.endHour) - parseInt(data.startHour);
      const parsedPrice = Math.max(parseFloat(customPriceStr) || 0, 0);
      const effectivePricePerHour = hours > 0 ? parsedPrice / hours : space?.price_per_hour ?? 0;

      createRecurringBookings.mutate(
        {
          venue_id: currentVenue.id,
          space_id: data.spaceId,
          customer_name: data.customerName,
          base_date: format(data.date, 'yyyy-MM-dd'),
          start_hour: parseInt(data.startHour),
          end_hour: parseInt(data.endHour),
          customer_email: data.customerEmail || null,
          customer_phone: data.customerPhone || null,
          customer_id: data.customerId || null,
          notes: data.notes || null,
          space_price_per_hour: effectivePricePerHour,
          recurrence_type: data.recurrenceType || 'weekly',
          recurrence_count: parseInt(data.recurrenceCount || '1'),
        },
        {
          onSuccess: () => {
            clearDraft();
            onOpenChange(false);
          },
          onSettled: () => { submitLockRef.current = false; },
        }
      );
    } else {
      const startTime = setMinutes(setHours(data.date, parseInt(data.startHour)), 0);
      const endTime = setMinutes(setHours(data.date, parseInt(data.endHour)), 0);
      const hours = parseInt(data.endHour) - parseInt(data.startHour);
      const parsedPrice = Math.max(parseFloat(customPriceStr) || 0, 0);
      const effectivePricePerHour = hours > 0 ? parsedPrice / hours : space?.price_per_hour ?? 0;
      
      createBookingAtomic.mutate(
        {
          venue_id: currentVenue.id,
          space_id: data.spaceId,
          customer_name: data.customerName,
          start_time: startTime.toISOString(),
          end_time: endTime.toISOString(),
          customer_email: data.customerEmail || null,
          customer_phone: data.customerPhone || null,
          customer_id: data.customerId || null,
          notes: data.notes || null,
          status: 'CONFIRMED',
          space_price_per_hour: effectivePricePerHour,
        },
        {
          onSuccess: () => {
            clearDraft();
            onOpenChange(false);
          },
          onSettled: () => { submitLockRef.current = false; },
        }
      );
    }
  };

  const formatCurrency = (value: number) => {
    return new Intl.NumberFormat('pt-BR', {
      style: 'currency',
      currency: 'BRL',
    }).format(value);
  };

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="sm:max-w-[600px] p-0 gap-0 max-h-[92dvh] flex flex-col overflow-hidden" aria-describedby={undefined}>
          {/* Progress indicator */}
          <div className="shrink-0 flex items-center justify-center gap-2 p-4 bg-muted/30 border-b border-border">
            {[1, 2, 3].map((s) => (
              <div key={s} className="flex items-center gap-2">
                <div
                  className={cn(
                    'w-8 h-8 rounded-full flex items-center justify-center text-sm font-medium transition-all duration-200',
                     step >= s
                       ? 'bg-primary text-primary-foreground'
                       : 'bg-muted text-muted-foreground'
                  )}
                >
                  {step > s ? <Check className="h-4 w-4" /> : s}
                </div>
                {s < 3 && (
                  <div
                    className={cn(
                      'w-12 h-1 rounded-full transition-all duration-200',
                      step > s ? 'bg-primary' : 'bg-muted'
                    )}
                  />
                )}
              </div>
            ))}
          </div>

          <DialogHeader className="shrink-0 px-6 pt-4">
            <DialogTitle>
              {step === 1 && 'Selecionar Cliente'}
              {step === 2 && 'Detalhes da Reserva'}
              {step === 3 && 'Confirmação'}
            </DialogTitle>
          </DialogHeader>

          <div className="flex flex-col min-h-0 flex-1">
            <div className="flex-1 min-h-0 overflow-y-auto">
            <div className="px-4 md:px-6 py-4 pb-6 min-h-[250px]">
              {/* Step 1: Customer */}
              {step === 1 && (
                <div className="space-y-4 animate-fade-in">
                  <div>
                    <Label className="mb-2 flex items-center gap-2">
                      <User className="h-4 w-4" />
                      Cliente
                    </Label>
                    <Popover open={customerPopoverOpen} onOpenChange={setCustomerPopoverOpen}>
                      <PopoverTrigger asChild>
                        <Button
                          variant="outline"
                          role="combobox"
                          className="w-full justify-between h-11"
                        >
                          {customerName || 'Buscar cliente...'}
                          <Search className="h-4 w-4 opacity-50" />
                        </Button>
                      </PopoverTrigger>
                      <PopoverContent className="w-[400px] p-0" align="start">
                        <Command shouldFilter={false}>
                          <CommandInput
                            placeholder="Digite nome, email ou telefone..."
                            value={customerSearch}
                            onValueChange={setCustomerSearch}
                          />
                          <CommandList>
                            <CommandEmpty>
                              <div className="p-4 text-center">
                                <p className="text-sm text-muted-foreground mb-3">
                                  Nenhum cliente encontrado
                                </p>
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  onClick={() => {
                                    setCustomerPopoverOpen(false);
                                    setNewCustomerDialogOpen(true);
                                  }}
                                >
                                  <Plus className="h-4 w-4 mr-2" />
                                  Novo Cliente
                                </Button>
                              </div>
                            </CommandEmpty>
                            <CommandGroup>
                              {filteredCustomers.map((customer) => (
                                <CommandItem
                                  key={customer.id}
                                  onSelect={() => handleSelectCustomer(customer)}
                                  className="cursor-pointer"
                                >
                                  <div className="flex items-center gap-3">
                                     <div className="w-8 h-8 rounded-full bg-primary/10 flex items-center justify-center">
                                       <User className="h-4 w-4 text-primary" />
                                    </div>
                                    <div>
                                      <div className="font-medium">{customer.name}</div>
                                      <div className="text-xs text-muted-foreground">
                                        {customer.email || customer.phone || 'Sem contato'}
                                      </div>
                                    </div>
                                  </div>
                                </CommandItem>
                              ))}
                            </CommandGroup>
                          </CommandList>
                        </Command>
                      </PopoverContent>
                    </Popover>
                  </div>

                  {customerName && (
                    <div className="space-y-4 animate-fade-in">
                      <Separator />
                      <div className="grid grid-cols-2 gap-4">
                        <div>
                          <Label className="flex items-center gap-2 mb-2">
                            <Mail className="h-4 w-4" />
                            Email
                          </Label>
                          <Input
                            placeholder="email@exemplo.com"
                            {...form.register('customerEmail')}
                          />
                        </div>
                        <div>
                          <Label className="flex items-center gap-2 mb-2">
                            <Phone className="h-4 w-4" />
                            Telefone
                          </Label>
                          <Input
                            placeholder="(00) 00000-0000"
                            {...form.register('customerPhone')}
                          />
                        </div>
                      </div>
                    </div>
                  )}

                  <div className="pt-4">
                    <Button
                      type="button"
                      variant="outline"
                      className="w-full"
                      onClick={() => setNewCustomerDialogOpen(true)}
                    >
                      <Plus className="h-4 w-4 mr-2" />
                      Cadastrar Novo Cliente
                    </Button>
                  </div>
                </div>
              )}

              {/* Step 2: Booking Details */}
              {step === 2 && (
                <div className="space-y-4 animate-fade-in">
                  {/* Space selection */}
                  <div>
                    <Label className="mb-2 flex items-center gap-2">
                      <MapPin className="h-4 w-4" />
                      Espaço
                    </Label>
                    <div className="grid grid-cols-2 gap-3">
                      {spaces.map((space) => {
                        const index = allSpaces.findIndex((s) => s.id === space.id);
                        const colors = getSpaceColor(index);
                        const isSelected = selectedSpaceId === space.id;

                        return (
                          <Card
                            key={space.id}
                            className={cn(
                              'p-3 cursor-pointer transition-all duration-200 border-2',
                              isSelected
                                 ? 'border-primary shadow-sm bg-primary/5'
                                 : 'border-transparent hover:border-muted hover:shadow-sm'
                            )}
                            onClick={() => setValue('spaceId', space.id)}
                          >
                            <div className="flex items-center gap-2">
                              <div className={cn('w-3 h-3 rounded-full', colors.dot)} />
                              <span className="font-medium text-sm">{space.name}</span>
                            </div>
                            <div className="text-xs text-muted-foreground mt-1">
                              {formatCurrency(space.price_per_hour ?? 0)}/hora
                            </div>
                          </Card>
                        );
                      })}
                    </div>
                    {errors.spaceId && (
                      <p className="text-sm text-destructive mt-1">{errors.spaceId.message}</p>
                    )}
                  </div>

                  {/* Date Selection */}
                  <div>
                    <Label className="mb-2 flex items-center gap-2">
                      <CalendarIcon className="h-4 w-4" />
                      Data
                    </Label>
                    <Popover open={datePickerOpen} onOpenChange={setDatePickerOpen}>
                      <PopoverTrigger asChild>
                        <Button variant="outline" className="w-full justify-start">
                          {selectedDate ? format(selectedDate, 'dd/MM/yyyy') : 'Selecionar data'}
                        </Button>
                      </PopoverTrigger>
                      <PopoverContent className="w-auto p-0" align="start">
                        <Calendar
                          mode="single"
                          selected={selectedDate}
                          onSelect={(date) => {
                            if (date) {
                              setValue('date', date);
                              setValue('startHour', '');
                              setValue('endHour', '');
                              setSelectedDuration(null);
                              setDatePickerOpen(false);
                            }
                          }}
                          locale={ptBR}
                          disabled={(date) => isBefore(date, startOfDay(new Date()))}
                          className="pointer-events-auto"
                        />
                      </PopoverContent>
                    </Popover>
                  </div>

                  {/* Available Time Slots */}
                  {selectedSpaceId && selectedDate && (
                    <div>
                      <Label className="mb-3 flex items-center gap-2">
                        <Clock className="h-4 w-4" />
                        Horário disponível
                      </Label>
                      {(() => {
                        const dayOfWeek = selectedDate.getDay();
                        const dayConfig = operatingHours.find(h => h.day_of_week === dayOfWeek);
                        if (dayConfig && !dayConfig.is_open) {
                          return (
                            <Card className="p-6 text-center bg-muted/50">
                              <p className="text-muted-foreground">Estabelecimento fechado neste dia</p>
                            </Card>
                          );
                        }
                        if (availableTimeSlots.length === 0) {
                          return (
                            <Card className="p-6 text-center bg-muted/50">
                              <p className="text-muted-foreground">Nenhum horário disponível</p>
                            </Card>
                          );
                        }
                        return (
                          <div className="grid grid-cols-4 gap-2">
                            {availableTimeSlots.map((hour) => {
                              const isOccupied = occupiedSlots.has(hour);
                              const isSelected = startHour === hour.toString();
                              return (
                                <Button
                                  key={hour}
                                  type="button"
                                  variant={isSelected ? 'default' : 'outline'}
                                  disabled={isOccupied}
                                  className={cn(
                                    'h-10',
                                    isSelected && 'bg-primary text-primary-foreground',
                                    isOccupied && 'opacity-50 line-through'
                                  )}
                                  onClick={() => handleTimeSlotSelect(hour)}
                                >
                                  {hour.toString().padStart(2, '0')}:00
                                </Button>
                              );
                            })}
                          </div>
                        );
                      })()}
                    </div>
                  )}

                  {/* Duration Selection */}
                  {startHour && (
                    <div>
                      <Label className="mb-3 flex items-center gap-2">
                        <Clock className="h-4 w-4" />
                        Duração
                      </Label>
                      {availableDurations.length === 0 ? (
                        <Card className="p-4 text-center bg-muted/50">
                          <p className="text-sm text-muted-foreground">Nenhuma duração disponível</p>
                        </Card>
                      ) : (
                        <div className="grid grid-cols-4 gap-2">
                          {availableDurations.map((d) => {
                            const isSelected = selectedDuration === d;
                            return (
                              <Button
                                key={d}
                                type="button"
                                variant={isSelected ? 'default' : 'outline'}
                                className={cn(
                                  'h-10',
                                  isSelected && 'bg-primary text-primary-foreground'
                                )}
                                onClick={() => handleDurationSelect(d)}
                              >
                                {d}h
                              </Button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Notes */}
                  <div>
                    <Label className="mb-2">Observações</Label>
                    <Textarea
                      placeholder="Adicione notas sobre a reserva..."
                      {...form.register('notes')}
                      rows={2}
                    />
                  </div>
                </div>
              )}

              {/* Step 3: Review + Recurrence */}
              {step === 3 && (
                <div className="space-y-4 animate-fade-in">
                  {/* Booking summary */}
                  <Card className="p-4 space-y-4">
                    <div className="flex items-center gap-3">
                       <div className="w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center">
                         <User className="h-5 w-5 text-primary" />
                      </div>
                      <div>
                        <div className="font-medium">{customerName}</div>
                        <div className="text-sm text-muted-foreground">
                          {watch('customerEmail') || watch('customerPhone') || 'Sem contato'}
                        </div>
                      </div>
                    </div>

                    <Separator />

                    <div className="grid grid-cols-2 gap-4 text-sm">
                      <div>
                        <span className="text-muted-foreground">Espaço</span>
                        <p className="font-medium">{selectedSpace?.name}</p>
                      </div>
                      <div>
                        <span className="text-muted-foreground">Data</span>
                        <p className="font-medium">
                          {selectedDate && format(selectedDate, "dd 'de' MMMM, yyyy", { locale: ptBR })}
                        </p>
                      </div>
                      <div>
                        <span className="text-muted-foreground">Horário</span>
                        <p className="font-medium">
                          {startHour?.padStart(2, '0')}:00 - {endHour?.padStart(2, '0')}:00
                        </p>
                      </div>
                      <div>
                        <span className="text-muted-foreground">Duração</span>
                        <p className="font-medium">
                          {parseInt(endHour || '0') - parseInt(startHour || '0')} hora(s)
                        </p>
                      </div>
                    </div>

                    {watch('notes') && (
                      <>
                        <Separator />
                        <div>
                          <span className="text-sm text-muted-foreground">Observações</span>
                          <p className="text-sm mt-1">{watch('notes')}</p>
                        </div>
                      </>
                    )}
                  </Card>

                  {/* Recurrence Toggle */}
                  <Card className="p-4 border-dashed">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-3">
                         <div className="w-10 h-10 rounded-full bg-muted flex items-center justify-center">
                           <Repeat className="h-5 w-5 text-muted-foreground" />
                        </div>
                        <div>
                          <Label className="text-sm font-medium">Reserva Recorrente</Label>
                          <p className="text-xs text-muted-foreground">
                            Repetir esta reserva automaticamente
                          </p>
                        </div>
                      </div>
                      <Switch
                        checked={isRecurring || false}
                        onCheckedChange={(checked) => {
                          setValue('isRecurring', checked);
                          if (!checked) {
                            setValue('recurrenceType', undefined);
                            setValue('recurrenceCount', undefined);
                          } else {
                            setValue('recurrenceType', 'weekly');
                            setValue('recurrenceCount', '4');
                          }
                        }}
                      />
                    </div>

                    {isRecurring && (
                      <div className="mt-4 pt-4 border-t border-dashed space-y-4 animate-fade-in">
                        <div className="grid grid-cols-2 gap-4">
                          <div>
                            <Label className="mb-2 text-xs">Frequência</Label>
                            <Select
                              value={recurrenceType}
                              onValueChange={(v) => setValue('recurrenceType', v as 'weekly' | 'monthly')}
                            >
                              <SelectTrigger>
                                <SelectValue placeholder="Selecione" />
                              </SelectTrigger>
                              <SelectContent>
                                {RECURRENCE_OPTIONS.map((opt) => (
                                  <SelectItem key={opt.value} value={opt.value}>
                                    {opt.label}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </div>
                          <div>
                            <Label className="mb-2 text-xs">Repetições</Label>
                            <Select
                              value={recurrenceCount}
                              onValueChange={(v) => setValue('recurrenceCount', v)}
                            >
                              <SelectTrigger>
                                <SelectValue placeholder="Selecione" />
                              </SelectTrigger>
                              <SelectContent>
                                {RECURRENCE_COUNT_OPTIONS.map((opt) => (
                                  <SelectItem key={opt.value} value={opt.value}>
                                    {opt.label}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </div>
                        </div>
                        <div className="text-xs text-muted-foreground bg-muted/50 p-2 rounded">
                          {recurrenceType === 'weekly' && recurrenceCount && (
                            <>Serão criadas <strong>{recurrenceCount} reservas</strong> (toda {format(selectedDate || new Date(), 'EEEE', { locale: ptBR })})</>
                          )}
                          {recurrenceType === 'monthly' && recurrenceCount && (
                            <>Serão criadas <strong>{recurrenceCount} reservas</strong> (todo dia {format(selectedDate || new Date(), 'd', { locale: ptBR })} do mês)</>
                          )}
                        </div>
                      </div>
                    )}
                  </Card>

                  {/* Editable Price */}
                  <Card className="p-4 space-y-2">
                    <Label className="text-sm font-medium flex items-center gap-2">
                      <DollarSign className="h-4 w-4" />
                      {isRecurring && recurrenceCount
                        ? 'Valor por reserva'
                        : 'Valor a cobrar nesta reserva'}
                    </Label>
                    <div className="relative">
                      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground text-sm">R$</span>
                      <Input
                        type="number"
                        min={0}
                        step={0.01}
                        value={customPriceStr}
                        onChange={(e) => setCustomPriceStr(e.target.value)}
                        className="pl-10 text-lg font-bold"
                        placeholder="0"
                      />
                    </div>
                    {isRecurring && recurrenceCount && customPriceStr && (
                      <p className="text-xs text-muted-foreground text-right">
                        Total: {formatCurrency((parseFloat(customPriceStr) || 0) * parseInt(recurrenceCount))} ({recurrenceCount} reservas)
                      </p>
                    )}
                  </Card>
                </div>
              )}
            </div>
            </div>

            {/* Footer */}
            <div className="shrink-0 flex items-center justify-between p-4 border-t border-border bg-muted/30">
              <Button
                type="button"
                variant="ghost"
                onClick={() => (step === 1 ? onOpenChange(false) : setStep(step - 1))}
              >
                {step === 1 ? 'Cancelar' : <><ChevronLeft className="h-4 w-4 mr-1" /> Voltar</>}
              </Button>

              {step < 3 ? (
                <Button
                  type="button"
                  onClick={() => {
                    const nextStep = step + 1;
                    if (nextStep === 3) {
                      setCustomPriceStr(String(pricePreview ?? 0));
                      setConfirmArmed(false);
      setCustomPriceStr('');
                      setTimeout(() => setConfirmArmed(true), 600);
                    }
                    setStep(nextStep);
                  }}
                  disabled={step === 1 ? !canProceedToStep2 : !canProceedToStep3}
                >
                  Continuar
                  <ChevronRight className="h-4 w-4 ml-1" />
                </Button>
              ) : (
                <Button
                  type="button"
                  onClick={handleFinalConfirm}
                  disabled={!confirmArmed || createBookingAtomic.isPending || createRecurringBookings.isPending || submitLockRef.current}
                >
                  {(createBookingAtomic.isPending || createRecurringBookings.isPending)
                    ? 'Criando...'
                    : !confirmArmed
                      ? 'Revise os dados...'
                      : 'Confirmar Reserva'}
                  <Check className="h-4 w-4 ml-1" />
                </Button>
              )}
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <CustomerFormDialog
        open={newCustomerDialogOpen}
        onOpenChange={setNewCustomerDialogOpen}
        customer={null}
      />
    </>
  );
}
